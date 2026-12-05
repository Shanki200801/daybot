import { beforeEach, describe, expect, it } from "vitest";
import { buildCtx } from "../src/core/ctx";
import type { Module } from "../src/core/module";
import { runDue } from "../src/core/scheduler";
import { Store } from "../src/core/store";
import { buildDigest, digestModule } from "../src/modules/digest";
import { FakeTransport, fixedClock, testDeps, testEnv } from "./helpers";

const e = testEnv();
let t: FakeTransport;
const ctxAt = (iso = "2026-12-06T00:15:00Z") => buildCtx(e, testDeps({ now: fixedClock(iso), transport: t }));

const mods: Module[] = [
  { id: "a", title: "Alpha", settings: [], enabledByDefault: true, digest: async () => ({ heading: "A", lines: ["a1"], buttons: [[{ label: "Open", url: "https://a.example" }]] }) },
  { id: "boom", title: "Boom", settings: [], enabledByDefault: true, digest: async () => { throw new Error("nope"); } },
  { id: "b", title: "Beta", settings: [], enabledByDefault: true, digest: async () => [{ heading: "B1", lines: ["b1"] }, { heading: "B2", lines: ["b2"], buttons: [[{ label: "Do", action: "b:do:1" }]] }] },
  { id: "off", title: "Off", settings: [], enabledByDefault: false, digest: async () => ({ heading: "OFF", lines: ["x"] }) },
  { id: "none", title: "None", settings: [], enabledByDefault: true, digest: async () => null },
];

beforeEach(async () => {
  await e.DB.exec("DELETE FROM settings; DELETE FROM schedule_runs; DELETE FROM kv;");
  t = new FakeTransport();
});

describe("digest", () => {
  it("title, registry order, isolation of a throwing module, merged buttons", async () => {
    const msg = await buildDigest(await ctxAt(), mods);
    expect(msg.title).toBe("☀️ Sun 6 Dec");
    expect(msg.sections).toEqual([
      { heading: "A", lines: ["a1"] },
      { heading: "Boom", lines: ["⚠️ couldn't load"] },
      { heading: "B1", lines: ["b1"] },
      { heading: "B2", lines: ["b2"] },
    ]);
    expect(msg.buttons).toEqual([[{ label: "Open", url: "https://a.example" }], [{ label: "Do", action: "b:do:1" }]]);
  });

  it("the send schedule runs once at 05:45", async () => {
    await runDue(await ctxAt("2026-12-06T00:14:00Z"), [digestModule]);
    expect(t.sent).toHaveLength(0);
    await runDue(await ctxAt(), [digestModule]);
    await runDue(await ctxAt(), [digestModule]);
    await runDue(await ctxAt("2026-12-06T00:20:00Z"), [digestModule]);
    expect(t.sent).toHaveLength(1);
    expect(t.sent[0].title).toBe("☀️ Sun 6 Dec");
  });

  it("respects a custom time", async () => {
    await new Store(e.DB, e.APP_KEY).set("digest", "time", "07:00");
    await runDue(await ctxAt(), [digestModule]);
    expect(t.sent).toHaveLength(0);
  });

  it("if the platform rejects the buttons, the digest still goes out without them", async () => {
    t.send = async function (msg, chat) {
      if (msg.buttons?.length) throw new Error("Bad Request: BUTTON_URL_INVALID");
      return FakeTransport.prototype.send.call(this, msg, chat);
    };
    await runDue(await ctxAt(), [digestModule]);
    expect(t.sent).toHaveLength(1);
    expect(t.sent[0].buttons).toBeUndefined();
  });

  it("/digest sends now", async () => {
    await digestModule.commands!.find((c) => c.name === "digest")!.run(await ctxAt("2026-12-06T10:00:00Z"), "");
    expect(t.sent).toHaveLength(1);
  });
});
