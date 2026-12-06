import { beforeEach, describe, expect, it } from "vitest";
import { buildCtx } from "../src/core/ctx";
import { inboxModule, markForwarded, pendingInbox } from "../src/modules/inbox";
import { FakeTransport, fixedClock, testDeps, testEnv } from "./helpers";

const e = testEnv();
let t: FakeTransport;
const ctxAt = (iso = "2026-12-06T06:00:00Z") => buildCtx(e, testDeps({ transport: t, now: fixedClock(iso) }));

beforeEach(async () => {
  await e.DB.exec("DELETE FROM inbox; DELETE FROM settings;");
  t = new FakeTransport();
});

describe("inbox", () => {
  it("free text is saved and acknowledged with the waiting count", async () => {
    await inboxModule.onText!(await ctxAt(), "Continue working on Skyrim mod");
    await inboxModule.onText!(await ctxAt("2026-12-06T06:05:00Z"), "  buy milk  ");
    expect(t.sent.map((m) => m.text)).toEqual([
      "📥 Saved to your inbox (1 waiting).",
      "📥 Saved to your inbox (2 waiting).",
    ]);
    const items = await pendingInbox(e.DB, 10);
    expect(items.map((i) => i.text)).toEqual(["Continue working on Skyrim mod", "buy milk"]);
    expect(items[0].createdAt).toBe(Date.parse("2026-12-06T06:00:00Z"));
  });

  it("blank text is ignored; very long text is capped", async () => {
    await inboxModule.onText!(await ctxAt(), "   ");
    expect(t.sent).toHaveLength(0);
    await inboxModule.onText!(await ctxAt(), "x".repeat(5000));
    expect((await pendingInbox(e.DB, 10))[0].text).toHaveLength(4000);
  });

  it("/inbox lists what is waiting; forwarded items drop out", async () => {
    const run = (ctx: Awaited<ReturnType<typeof ctxAt>>) => inboxModule.commands!.find((c) => c.name === "inbox")!.run(ctx, "");
    await run(await ctxAt());
    expect(t.sent[0].text).toBe("📥 Your inbox is empty.");
    await inboxModule.onText!(await ctxAt(), "first");
    await inboxModule.onText!(await ctxAt(), "second");
    const [a] = await pendingInbox(e.DB, 10);
    await markForwarded(e.DB, [a.id], new Date("2026-12-06T07:00:00Z"));
    t = new FakeTransport();
    await run(await ctxAt());
    expect(t.sent[0].text).toBe("• second");
    expect(t.sent[0].title).toBe("📥 Inbox (1 waiting)");
  });

  it("digest shows the waiting count only when something is waiting", async () => {
    expect(await inboxModule.digest!(await ctxAt())).toBeNull();
    await inboxModule.onText!(await ctxAt(), "idea");
    expect(await inboxModule.digest!(await ctxAt())).toEqual({ heading: "📥 Inbox", lines: ["1 note waiting — /inbox to see it"] });
  });
});
