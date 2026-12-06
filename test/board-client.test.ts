import { beforeEach, describe, expect, it, vi } from "vitest";
import { buildCtx } from "../src/core/ctx";
import type { Ctx } from "../src/core/module";
import { Store } from "../src/core/store";
import { BoardError, boardConfig, boardDigest, createCard, listBoards, patchCard } from "../src/modules/board/client";
import { FakeTransport, fakeFetch, fixedClock, json, testDeps, testEnv } from "./helpers";

const e = testEnv();
const store = () => new Store(e.DB, e.APP_KEY);
const TOKEN = "tok_secret_123";
const URL_ = "https://board.example.dev";
const CARD = { id: "c1", board_id: "b1", board: "Inbox", column: "todo", title: "Buy milk", body: "", tags: [], url: "https://board.example.dev/c/c1" };
const cfg = { url: URL_, token: TOKEN };

async function ctxWith(deps: Parameters<typeof testDeps>[0]): Promise<Ctx> {
  return buildCtx(e, testDeps({ now: fixedClock("2026-12-06T00:15:00Z"), transport: new FakeTransport(), ...deps }));
}

beforeEach(async () => {
  await e.DB.exec("DELETE FROM settings; DELETE FROM secrets; DELETE FROM kv;");
  await store().set("board", "url", ` ${URL_}/ `);
  await store().setSecret("board.token", TOKEN);
});

describe("boardConfig", () => {
  it("trims the url, strips trailing slash, reads the secret", async () => {
    expect(await boardConfig(await ctxWith({}))).toEqual({ url: URL_, token: TOKEN });
  });
  it("is null when url or token is missing", async () => {
    await store().set("board", "url", "  ");
    expect(await boardConfig(await ctxWith({}))).toBeNull();
    await store().set("board", "url", URL_);
    await e.DB.exec("DELETE FROM secrets;");
    expect(await boardConfig(await ctxWith({}))).toBeNull();
  });
});

describe("board client", () => {
  it("sends bearer + JSON; parses card", async () => {
    const f = fakeFetch({ [`POST ${URL_}/api/cards`]: () => json({ card: CARD, sorted: true }, 201) });
    const r = await createCard(await ctxWith({ fetch: f }), cfg, { text: "Buy milk", source: "telegram", external_id: "tg:1" });
    expect(r).toEqual({ card: CARD, sorted: true });
    const req = f.calls[0];
    expect(req.headers.get("authorization")).toBe(`Bearer ${TOKEN}`);
    expect(req.headers.get("content-type")).toContain("application/json");
    expect(await req.json()).toEqual({ text: "Buy milk", source: "telegram", external_id: "tg:1" });
  });

  it("patchCard unwraps the card; boardDigest returns the digest", async () => {
    const f = fakeFetch({
      [`PATCH ${URL_}/api/cards/c1`]: () => json({ card: CARD }),
      [`GET ${URL_}/api/digest`]: () => json({ doing: [CARD], todo: [{ board: "Inbox", count: 2 }] }),
    });
    const ctx = await ctxWith({ fetch: f });
    expect(await patchCard(ctx, cfg, "c1", { archived: true })).toEqual(CARD);
    expect(await f.calls[0].json()).toEqual({ archived: true });
    expect(await boardDigest(ctx, cfg)).toEqual({ doing: [CARD], todo: [{ board: "Inbox", count: 2 }] });
  });

  it("5xx / timeout / non-JSON → BoardError without the token in the message", async () => {
    const errs: BoardError[] = [];
    const grab = async (p: Promise<unknown>) => { try { await p; } catch (x) { errs.push(x as BoardError); } };
    const input = { text: "x", source: "telegram" as const };
    const key = `POST ${URL_}/api/cards`;

    await grab(createCard(await ctxWith({ fetch: fakeFetch({ [key]: () => json({ error: "boom" }, 500) }) }), cfg, input));
    expect(errs[0]).toBeInstanceOf(BoardError);
    expect(errs[0].status).toBe(500);
    expect(errs[0].message).toBe("board 500: boom");

    await grab(createCard(await ctxWith({ fetch: fakeFetch({ [key]: () => new Response("<html>", { status: 200 }) }) }), cfg, input));
    expect(errs[1].message).toBe("board returned an invalid response");

    await grab(createCard(await ctxWith({ fetch: fakeFetch({ [key]: () => json({ nope: 1 }, 201) }) }), cfg, input));
    expect(errs[2].message).toBe("board returned an invalid response");

    await grab(createCard(await ctxWith({ fetch: (async () => { throw new Error(`down ${TOKEN}`); }) as unknown as typeof fetch }), cfg, input));
    expect(errs[3].message).toBe("board unreachable");

    const ctx = await ctxWith({ fetch: ((_u: unknown, init?: RequestInit) => new Promise((_, rej) => init?.signal?.addEventListener("abort", () => rej(new DOMException("aborted", "AbortError"))))) as unknown as typeof fetch });
    vi.useFakeTimers();
    try {
      const p = grab(createCard(ctx, cfg, input));
      // 12 s: longer than board's own 6 s AI timeout, so a slow model yields sorted=false, not "unreachable".
      await vi.advanceTimersByTimeAsync(11_999);
      expect(errs).toHaveLength(4);
      await vi.advanceTimersByTimeAsync(1);
      await p;
    } finally { vi.useRealTimers(); }
    expect(errs[4].message).toBe("board timed out");

    for (const x of errs) { expect(x).toBeInstanceOf(BoardError); expect(x.message).not.toContain(TOKEN); }
  });

  it("service binding is used when present", async () => {
    const viaFetch = fakeFetch({});
    const binding = fakeFetch({ [`GET ${URL_}/api/boards`]: () => json({ boards: [{ id: "b1", name: "Inbox" }] }) });
    const ctx = await ctxWith({ fetch: viaFetch, board: { fetch: binding } as unknown as Fetcher });
    expect(await listBoards(ctx, cfg)).toEqual([{ id: "b1", name: "Inbox" }]);
    expect(binding.calls).toHaveLength(1);
    expect(binding.calls[0].headers.get("authorization")).toBe(`Bearer ${TOKEN}`);
    expect(viaFetch.calls).toHaveLength(0);
  });

  it("listBoards is cached for ten minutes", async () => {
    const f = fakeFetch({ [`GET ${URL_}/api/boards`]: () => json({ boards: [{ id: "b1", name: "Inbox" }] }) });
    await listBoards(await ctxWith({ fetch: f }), cfg);
    await listBoards(await ctxWith({ fetch: f }), cfg);
    await listBoards(await ctxWith({ fetch: f, now: fixedClock("2026-12-06T00:24:00Z") }), cfg);
    expect(f.calls).toHaveLength(1);
    await listBoards(await ctxWith({ fetch: f, now: fixedClock("2026-12-06T00:26:00Z") }), cfg);
    expect(f.calls).toHaveLength(2);
  });

  it("a 4xx from patchCard clears the cached board list; a 5xx keeps it", async () => {
    const now = new Date("2026-12-06T00:15:00Z");
    const seed = () => store().kvPut("board:boards", JSON.stringify([{ id: "gone", name: "Gone" }]), 600, now);
    for (const [status, cleared] of [[400, true], [404, true], [500, false]] as const) {
      await seed();
      const f = fakeFetch({ [`PATCH ${URL_}/api/cards/c1`]: () => json({ error: "unknown board: gone" }, status) });
      const err = await patchCard(await ctxWith({ fetch: f }), cfg, "c1", { board_id: "gone" }).catch((x) => x);
      expect(err).toBeInstanceOf(BoardError);
      expect(err.status).toBe(status);
      expect(await store().kvGet("board:boards", now) === null, String(status)).toBe(cleared);
    }
  });

  it("rejects cards with missing or malformed fields", async () => {
    const { tags: _t, ...noTags } = CARD;
    for (const bad of [noTags, { ...CARD, tags: "x" }, { ...CARD, tags: [1] }, { ...CARD, url: undefined }]) {
      const f = fakeFetch({ [`POST ${URL_}/api/cards`]: () => json({ card: bad, sorted: true }, 201) });
      await expect(createCard(await ctxWith({ fetch: f }), cfg, { text: "x", source: "telegram" })).rejects.toThrow("board returned an invalid response");
    }
    const { tags: _u, ...noTags2 } = CARD;
    const f = fakeFetch({ [`GET ${URL_}/api/digest`]: () => json({ doing: [CARD, noTags2], todo: [] }) });
    await expect(boardDigest(await ctxWith({ fetch: f }), cfg)).rejects.toThrow("board returned an invalid response");
    const g = fakeFetch({ [`GET ${URL_}/api/digest`]: () => json({ doing: [], todo: [{ board: "x" }] }) });
    await expect(boardDigest(await ctxWith({ fetch: g }), cfg)).rejects.toThrow("board returned an invalid response");
  });

  it("redacts the token from server error text", async () => {
    const f = fakeFetch({ [`GET ${URL_}/api/boards`]: () => json({ error: `${TOKEN} leaked` }, 401) });
    const err = await listBoards(await ctxWith({ fetch: f }), cfg).catch((x) => x);
    expect(err).toBeInstanceOf(BoardError);
    expect(err.message).toBe("board 401: *** leaked");
  });
});
