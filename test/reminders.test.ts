import type { Incoming } from "tgnotify/core";
import { beforeEach, describe, expect, it } from "vitest";
import { buildCtx } from "../src/core/ctx";
import { runDue } from "../src/core/scheduler";
import { Store } from "../src/core/store";
import { remindersModule as rem } from "../src/modules/reminders";
import { FakeTransport, fixedClock, testDeps, testEnv } from "./helpers";

const e = testEnv();
const store = () => new Store(e.DB, e.APP_KEY);
let t: FakeTransport;

/** Local IST time → ctx. */
const at = (date: string, hhmm: string) => {
  const d = new Date(`${date}T${hhmm}:00+05:30`);
  return buildCtx(e, testDeps({ transport: t, now: fixedClock(d.toISOString()) }));
};
const tick = async (date: string, hhmm: string) => runDue(await at(date, hhmm), [rem]);
const tapInc = (id = 1): Incoming => ({
  transport: "fake", chat: "1", from: "me", raw: null, kind: "action", action: "reminders:take:b12",
  ref: { transport: "fake", chat: "1", ids: [id] }, ackId: "cb",
});

beforeEach(async () => {
  await e.DB.exec("DELETE FROM settings; DELETE FROM kv; DELETE FROM schedule_runs;");
  await store().set("reminders", "b12_last_taken", "2026-12-02");
  t = new FakeTransport();
});

describe("B12 reminder", () => {
  it("not due on day 3, due on day 4 with a Taken button, nag at 20:00, tap marks taken", async () => {
    await tick("2026-12-05", "09:00");
    expect(t.sent).toEqual([]);

    await tick("2026-12-06", "09:00");
    expect(t.sent).toHaveLength(1);
    expect(t.sent[0].text).toContain("B12 due");
    expect(t.sent[0].buttons).toEqual([[{ label: "Taken ✓", action: "reminders:take:b12" }]]);

    await tick("2026-12-06", "20:00");
    expect(t.sent).toHaveLength(2);
    expect(t.sent[1].text).toContain("Still due");

    await rem.actions!.take(await at("2026-12-06", "20:05"), "b12", tapInc(2));
    expect(await store().get("reminders", "b12_last_taken")).toBe("2026-12-06");
    expect(t.edits).toHaveLength(1);
    expect(t.edits[0].msg.text).toContain("taken");
    expect(t.edits[0].msg.buttons ?? []).toEqual([]);

    await tick("2026-12-07", "09:00");
    expect(t.sent).toHaveLength(2);
  });

  it("keeps reminding daily until taken", async () => {
    await tick("2026-12-06", "09:00");
    await tick("2026-12-07", "09:00");
    expect(t.sent.map((m) => m.text)).toEqual([expect.stringContaining("B12 due"), expect.stringContaining("B12 due")]);
  });

  it("digest shows it when due; taking it from the digest skips the 09:00 message", async () => {
    const ctx = await at("2026-12-06", "05:45");
    const sec = await rem.digest!(ctx);
    expect(sec).toEqual({ heading: "💊 Reminders", lines: ["B12 due today"], buttons: [[{ label: "Taken ✓", action: "reminders:take:b12" }]] });
    await rem.actions!.take(ctx, "b12", tapInc());
    expect(await rem.digest!(await at("2026-12-06", "06:00"))).toBeNull();
    await tick("2026-12-06", "09:00");
    expect(t.sent).toEqual([]);
  });

  it("/b12 logs it", async () => {
    await rem.commands!.find((c) => c.name === "b12")!.run(await at("2026-12-06", "10:00"), "");
    expect(await store().get("reminders", "b12_last_taken")).toBe("2026-12-06");
    expect(t.sent[0].text).toContain("Logged B12");
  });

  it("first run with no last_taken starts the cycle today", async () => {
    await e.DB.exec("DELETE FROM settings;");
    await tick("2026-12-06", "09:00");
    expect(t.sent).toEqual([]);
    expect(await store().get("reminders", "b12_last_taken")).toBe("2026-12-06");
  });
});
