import type { Incoming } from "tgnotify/core";
import { beforeEach, describe, expect, it } from "vitest";
import { buildCtx } from "../src/core/ctx";
import type { Ctx } from "../src/core/module";
import { Store } from "../src/core/store";
import { boardModule } from "../src/modules/board/index";
import { saveToInbox } from "../src/modules/inbox";
import { FakeTransport, fakeFetch, fixedClock, json, testDeps, testEnv } from "./helpers";

const e = testEnv();
const store = () => new Store(e.DB, e.APP_KEY);
const URL_ = "https://board.example.dev";
const CARD = { id: "c1", board_id: "b1", board: "Work", column: "todo", title: "Buy <milk>", body: "", tags: [], url: `${URL_}/c/c1` };
const BOARDS = [{ id: "b1", name: "Work" }, { id: "b2", name: "Home" }, { id: "b3", name: "Ideas" }, { id: "b4", name: "Read" }];

async function ctxWith(f?: ReturnType<typeof fakeFetch>) {
  const t = new FakeTransport();
  const ctx: Ctx = await buildCtx(e, testDeps({ now: fixedClock("2026-12-06T00:15:00Z"), transport: t, ...(f ? { fetch: f } : {}) }));
  return { ctx, t };
}
const action = (a: string): Incoming => ({ kind: "action", action: a, chat: "1", ref: { transport: "fake", chat: "1", ids: [1] } } as unknown as Incoming);
const inboxCount = async () => (await e.DB.prepare("SELECT COUNT(*) AS n FROM inbox").first<{ n: number }>())!.n;

beforeEach(async () => {
  await e.DB.exec("DELETE FROM settings; DELETE FROM secrets; DELETE FROM kv; DELETE FROM inbox;");
  await store().set("board", "url", URL_);
  await store().setSecret("board.token", "tok");
});

const routes = (sorted = true, card = CARD) => ({
  [`POST ${URL_}/api/cards`]: () => json({ card, sorted }, 201),
  [`GET ${URL_}/api/boards`]: () => json({ boards: BOARDS }),
});

describe("board capture", () => {
  it("configured: forwards and replies with board + move buttons for the 3 others + Undo", async () => {
    const f = fakeFetch(routes());
    const { ctx, t } = await ctxWith(f);
    await boardModule.onText!(ctx, "Buy <milk>");
    expect(JSON.parse(await f.calls[0]!.text())).toEqual({ text: "Buy <milk>", source: "telegram" });
    expect(t.sent).toHaveLength(1);
    expect(t.sent[0]!.text).toBe('💡 Work: "Buy <milk>"');
    expect(t.sent[0]!.buttons).toEqual([
      [{ label: "Home", action: "board:mv:c1:b2" }, { label: "Ideas", action: "board:mv:c1:b3" }],
      [{ label: "Read", action: "board:mv:c1:b4" }],
      [{ label: "↩︎ Undo", action: "board:undo:c1" }],
    ]);
    expect(await inboxCount()).toBe(0);
  });

  it("sorted=false uses the fallback copy", async () => {
    const { ctx, t } = await ctxWith(fakeFetch(routes(false, { ...CARD, board: "Ideas", title: "x" })));
    await boardModule.onText!(ctx, "x");
    expect(t.sent[0]!.text).toBe('💡 Ideas: "x" (couldn\'t sort it, so it went to Ideas)');
  });

  it("board 503 → saved to inbox with the unreachable reply", async () => {
    const { ctx, t } = await ctxWith(fakeFetch({ [`POST ${URL_}/api/cards`]: () => json({ error: "down" }, 503) }));
    await boardModule.onText!(ctx, "later");
    expect(t.sent[0]!.text).toBe("📥 Board unreachable — saved to your inbox (1 waiting). I'll forward it.");
    expect(await inboxCount()).toBe(1);
  });

  it("not configured → inbox reply, no fetch", async () => {
    await e.DB.exec("DELETE FROM secrets;");
    const f = fakeFetch({});
    const { ctx, t } = await ctxWith(f);
    await boardModule.onText!(ctx, "note");
    expect(f.calls).toHaveLength(0);
    expect(t.sent[0]!.text).toBe("📥 Saved to your inbox (1 waiting).");
  });

  it("mv edits the message and toasts; undo archives and clears buttons", async () => {
    const f = fakeFetch({
      ...routes(),
      [`PATCH ${URL_}/api/cards/c1`]: async (req) => {
        const b = await req.json() as { board_id?: string; archived?: boolean };
        return json({ card: b.board_id ? { ...CARD, board_id: "b2", board: "Home" } : CARD });
      },
    });
    const { ctx, t } = await ctxWith(f);
    const toast = await boardModule.actions!.mv!(ctx, "c1:b2", action("board:mv:c1:b2"));
    expect(toast).toBe("Moved to Home");
    expect(t.edits[0]!.msg.text).toBe('💡 Home: "Buy <milk>"');
    expect(t.edits[0]!.msg.buttons!.flat().map((b) => b.label)).toEqual(["Work", "Ideas", "Read", "↩︎ Undo"]);
    const u = await boardModule.actions!.undo!(ctx, "c1", action("board:undo:c1"));
    expect(u).toBe("Removed");
    expect(JSON.parse(await f.calls.at(-1)!.text())).toEqual({ archived: true });
    expect(t.edits[1]!.msg.text).toBe('↩︎ Removed "Buy <milk>"');
    expect(t.edits[1]!.msg.buttons).toEqual([]);
  });

  it("mv on BoardError toasts and leaves the message", async () => {
    const { ctx, t } = await ctxWith(fakeFetch({ [`PATCH ${URL_}/api/cards/c1`]: () => json({ error: "x" }, 500) }));
    expect(await boardModule.actions!.mv!(ctx, "c1:b2", action("x"))).toBe("Board unreachable — try again");
    expect(t.edits).toHaveLength(0);
  });

  it("every callback_data ≤ 64 bytes (realistic ids)", async () => {
    const boards = ["a", "b", "c", "d"].map((x) => ({ id: x.repeat(8), name: x }));
    const { ctx, t } = await ctxWith(fakeFetch({
      [`POST ${URL_}/api/cards`]: () => json({ card: { ...CARD, id: "k".repeat(8), board_id: boards[0]!.id }, sorted: true }, 201),
      [`GET ${URL_}/api/boards`]: () => json({ boards }),
    }));
    await boardModule.onText!(ctx, "hi");
    const all = t.sent[0]!.buttons!.flat();
    expect(all).toHaveLength(4);
    for (const b of all) expect(new TextEncoder().encode((b as { action: string }).action).length).toBeLessThanOrEqual(64);
  });

  it("drops a move button over 64 bytes, keeps the rest and Undo, and logs it", async () => {
    const long = "z".repeat(60);
    const boards = [{ id: "b1", name: "Work" }, { id: "b2", name: "Home" }, { id: long, name: "Long" }];
    const { ctx, t } = await ctxWith(fakeFetch({
      [`POST ${URL_}/api/cards`]: () => json({ card: CARD, sorted: true }, 201),
      [`GET ${URL_}/api/boards`]: () => json({ boards }),
    }));
    const logs: string[] = [];
    ctx.log = (m: string) => { logs.push(m); };
    await boardModule.onText!(ctx, "hi");
    const all = t.sent[0]!.buttons!.flat() as { label: string; action: string }[];
    expect(all.map((b) => b.label)).toEqual(["Home", "↩︎ Undo"]);
    expect(all.every((b) => new TextEncoder().encode(b.action).length <= 64)).toBe(true);
    expect(logs).toContain(`board: dropped button over 64 bytes: ${long}`);
    expect(logs.join("\n")).not.toContain("tok");
  });

  it("listBoards failure still sends the reply with only Undo", async () => {
    const { ctx, t } = await ctxWith(fakeFetch({
      [`POST ${URL_}/api/cards`]: () => json({ card: CARD, sorted: true }, 201),
      [`GET ${URL_}/api/boards`]: () => json({ error: "x" }, 500),
    }));
    await boardModule.onText!(ctx, "hi");
    expect(t.sent[0]!.text).toBe('💡 Work: "Buy <milk>"');
    expect(t.sent[0]!.buttons).toEqual([[{ label: "↩︎ Undo", action: "board:undo:c1" }]]);
  });

  it("a throwing edit after a successful patch still returns the success toast", async () => {
    const { ctx, t } = await ctxWith(fakeFetch({
      ...routes(),
      [`PATCH ${URL_}/api/cards/c1`]: () => json({ card: { ...CARD, board_id: "b2", board: "Home" } }),
    }));
    t.edit = async () => { throw new Error("message is not modified"); };
    expect(await boardModule.actions!.mv!(ctx, "c1:b2", action("x"))).toBe("Moved to Home");
    expect(await boardModule.actions!.undo!(ctx, "c1", action("x"))).toBe("Removed");
  });
});

const seed = async (...texts: string[]) => { for (const x of texts) await e.DB.prepare("INSERT INTO inbox (text, created_at) VALUES (?, 1)").bind(x).run(); };
const waitingCount = async () => (await e.DB.prepare("SELECT COUNT(*) AS n FROM inbox WHERE forwarded_at IS NULL").first<{ n: number }>())!.n;
const cardCard = (title = "t") => ({ ...CARD, title });

describe("board flush", () => {
  it("flush forwards oldest first with external_id and marks them; stops at first failure", async () => {
    await seed("one", "two", "three");
    const ids = (await e.DB.prepare("SELECT id FROM inbox ORDER BY id").all<{ id: number }>()).results.map((r) => r.id);
    let n = 0;
    const f = fakeFetch({ [`POST ${URL_}/api/cards`]: () => (++n === 2 ? json({ error: "down" }, 503) : json({ card: CARD, sorted: true }, 201)) });
    const { ctx } = await ctxWith(f);
    await boardModule.runSchedule!(ctx, "flush");
    expect(f.calls).toHaveLength(2);
    expect(JSON.parse(await f.calls[0]!.text())).toEqual({ text: "one", source: "telegram", external_id: `daybot-inbox:${ids[0]}` });
    expect(JSON.parse(await f.calls[1]!.text()).text).toBe("two");
    expect(await waitingCount()).toBe(2);
    const left = (await e.DB.prepare("SELECT text FROM inbox WHERE forwarded_at IS NULL ORDER BY id").all<{ text: string }>()).results.map((r) => r.text);
    expect(left).toEqual(["two", "three"]);
  });

  it("a second flush after a crash between create and mark does not duplicate", async () => {
    await seed("once");
    const cards = new Map<string, unknown>();
    const f = fakeFetch({
      [`POST ${URL_}/api/cards`]: async (req) => {
        const b = await req.json() as { external_id: string };
        if (!cards.has(b.external_id)) cards.set(b.external_id, CARD);
        return json({ card: CARD, sorted: true }, 201);
      },
    });
    const { ctx } = await ctxWith(f);
    await boardModule.runSchedule!(ctx, "flush");
    await e.DB.exec("UPDATE inbox SET forwarded_at = NULL"); // simulate crash before mark
    await boardModule.runSchedule!(ctx, "flush");
    expect(f.calls).toHaveLength(2);
    expect(cards.size).toBe(1);
    expect(await waitingCount()).toBe(0);
  });

  it("not configured: flush does nothing and makes no fetch", async () => {
    await e.DB.exec("DELETE FROM secrets;");
    await saveToInbox((await ctxWith()).ctx, "keep");
    const f = fakeFetch({});
    const { ctx } = await ctxWith(f);
    await boardModule.runSchedule!(ctx, "flush");
    expect(f.calls).toHaveLength(0);
    expect(await waitingCount()).toBe(1);
  });
});

describe("board digest + /board", () => {
  const dig = (doing: unknown[], todo: unknown[]) => ({ [`GET ${URL_}/api/digest`]: () => json({ doing, todo }) });

  it("digest section text", async () => {
    const { ctx } = await ctxWith(fakeFetch(dig([cardCard("A <b>"), cardCard("B")], [{ board: "Work", count: 3 }, { board: "Home", count: 0 }, { board: "Read", count: 2 }])));
    expect(await boardModule.digest!(ctx)).toEqual({ heading: "🗂 Board", lines: ["Doing: A <b>, B", "To do: Work 3 · Read 2"] });
  });

  it("digest caps titles at 5 with +N more", async () => {
    const doing = ["1", "2", "3", "4", "5", "6", "7"].map(cardCard);
    const { ctx } = await ctxWith(fakeFetch(dig(doing, [])));
    expect(await boardModule.digest!(ctx)).toEqual({ heading: "🗂 Board", lines: ["Doing: 1, 2, 3, 4, 5 +2 more"] });
  });

  it("digest empty → nothing in progress; not configured → null", async () => {
    const { ctx } = await ctxWith(fakeFetch(dig([], [{ board: "Work", count: 0 }])));
    expect(await boardModule.digest!(ctx)).toEqual({ heading: "🗂 Board", lines: ["nothing in progress"] });
    await e.DB.exec("DELETE FROM secrets;");
    const g = fakeFetch({});
    expect(await boardModule.digest!((await ctxWith(g)).ctx)).toBeNull();
    expect(g.calls).toHaveLength(0);
  });

  it("unreachable digest line", async () => {
    const { ctx } = await ctxWith(fakeFetch({ [`GET ${URL_}/api/digest`]: () => json({ error: "x" }, 503) }));
    expect(await boardModule.digest!(ctx)).toEqual({ heading: "🗂 Board", lines: ["⚠️ board unreachable"] });
  });

  it("/board sends section + Open board button", async () => {
    const { ctx, t } = await ctxWith(fakeFetch(dig([cardCard("A")], [])));
    await boardModule.commands![0]!.run(ctx, "");
    expect(t.sent[0]).toEqual({ sections: [{ heading: "🗂 Board", lines: ["Doing: A"] }], buttons: [[{ label: "Open board", url: `${URL_}/b/ideas` }]] });
  });

  it("/board not configured → setup hint, no button", async () => {
    await e.DB.exec("DELETE FROM secrets;");
    const { ctx, t } = await ctxWith();
    await boardModule.commands![0]!.run(ctx, "");
    expect(t.sent[0]).toEqual({ text: "Board isn't set up yet — add its URL and token on the setup page." });
  });
});
