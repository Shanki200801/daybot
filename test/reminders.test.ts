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
const TAKEN = [[{ label: "Taken ✓", action: "reminders:take:b12" }]];
const DIGEST_TAKEN = [[{ label: "B12 taken ✓", action: "reminders:take:digest" }]];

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
  it("tells you when it's a B12 day, nags at 20:00, tap marks taken", async () => {
    await tick("2026-12-05", "09:00");
    expect(t.sent).toEqual([]);

    await tick("2026-12-06", "09:00");
    expect(t.sent).toHaveLength(1);
    expect(t.sent[0].text).toBe("💊 It's a B12 day! It's been 4 days since your last one.");
    expect(t.sent[0].buttons).toEqual(TAKEN);

    await tick("2026-12-06", "20:00");
    expect(t.sent).toHaveLength(2);
    expect(t.sent[1].text).toContain("still a B12 day");

    await rem.actions!.take(await at("2026-12-06", "20:05"), "b12", tapInc(2));
    expect(await store().get("reminders", "b12_last_taken")).toBe("2026-12-06");
    expect(t.edits[0].msg.text).toBe("💊 B12 taken ✓ Next B12 day: Thu 10 Dec.");
    expect(t.edits[0].msg.buttons ?? []).toEqual([]);

    await tick("2026-12-07", "09:00");
    expect(t.sent).toHaveLength(2);
  });

  it("keeps reminding daily until taken, counting the days", async () => {
    await tick("2026-12-06", "09:00");
    await tick("2026-12-07", "09:00");
    expect(t.sent.map((m) => m.text)).toEqual([
      "💊 It's a B12 day! It's been 4 days since your last one.",
      "💊 It's a B12 day! It's been 5 days since your last one.",
    ]);
  });

  it("digest: B12 day with a button; otherwise the next B12 day", async () => {
    const ctx = await at("2026-12-06", "05:45");
    expect(await rem.digest!(ctx)).toEqual({ heading: "💊 Reminders", lines: ["B12 day today — 4 days since the last one"], buttons: DIGEST_TAKEN });
    // Tapping on the digest must not overwrite the digest: no edit, just a toast.
    const toast = await rem.actions!.take(ctx, "digest", tapInc());
    expect(t.edits).toEqual([]);
    expect(toast).toBe("B12 logged ✓ Next B12 day: Thu 10 Dec");
    expect(await rem.digest!(await at("2026-12-06", "06:00"))).toEqual({ heading: "💊 Reminders", lines: ["Next B12 day: Thu 10 Dec (in 4 days)"] });
    await tick("2026-12-06", "09:00");
    expect(t.sent).toEqual([]);
  });

  it("/b12 shows the status with a button; logging is the button", async () => {
    const cmd = rem.commands!.find((c) => c.name === "b12")!;
    await cmd.run(await at("2026-12-04", "10:00"), "");
    expect(t.sent[0].text).toBe("💊 Next B12 day: Sun 6 Dec (in 2 days). Last taken Wed 2 Dec.");
    expect(t.sent[0].buttons).toEqual([[{ label: "I took it today", action: "reminders:take:b12" }]]);
    await cmd.run(await at("2026-12-06", "10:00"), "");
    expect(t.sent[1].text).toBe("💊 It's a B12 day! It's been 4 days since your last one.");
    expect(t.sent[1].buttons).toEqual(TAKEN);
    expect(await store().get("reminders", "b12_last_taken")).toBe("2026-12-02");
  });

  it("with no record yet, today is a B12 day", async () => {
    await e.DB.exec("DELETE FROM settings;");
    await tick("2026-12-06", "09:00");
    expect(t.sent[0].text).toBe("💊 It's a B12 day! Take it and tap Taken ✓ so I can keep count.");
    expect(t.sent[0].buttons).toEqual(TAKEN);
  });
});
