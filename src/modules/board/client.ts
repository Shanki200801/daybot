import type { Ctx } from "../../core/module";

export interface BoardCard {
  id: string;
  board_id: string;
  board: string;
  column: string;
  title: string;
  body: string;
  tags: string[];
  url: string;
}

export class BoardError extends Error {
  constructor(message: string, readonly status?: number) {
    super(message);
    this.name = "BoardError";
  }
}

export interface BoardConfig { url: string; token: string }
export interface BoardInfo { id: string; name: string }
export interface BoardDigest { doing: BoardCard[]; todo: { board: string; count: number }[] }

/** Longer than board's own 6 s AI timeout, so a slow model yields "sorted=false", not "board unreachable". */
const TIMEOUT_MS = 12000;
const BOARDS_KEY = "board:boards";
const BOARDS_TTL = 600;

export async function boardConfig(ctx: Ctx): Promise<BoardConfig | null> {
  const url = ((await ctx.setting("board", "url")) ?? "").trim().replace(/\/+$/, "");
  const token = ((await ctx.store.getSecret("board.token")) ?? "").trim();
  return url && token ? { url, token } : null;
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const str = (v: unknown): v is string => typeof v === "string";
const isCard = (v: unknown): v is BoardCard =>
  isObj(v) && ["id", "board_id", "board", "column", "title", "body", "url"].every((k) => str(v[k])) &&
  Array.isArray(v.tags) && v.tags.every(str);
const isBoard = (v: unknown): v is BoardInfo => isObj(v) && typeof v.id === "string" && typeof v.name === "string";
const invalid = () => new BoardError("board returned an invalid response");

/** One authenticated JSON call. Errors never include the token or request headers. */
async function call(ctx: Ctx, cfg: BoardConfig, method: string, path: string, body?: unknown): Promise<Record<string, unknown>> {
  const init: RequestInit = {
    method,
    headers: { authorization: `Bearer ${cfg.token}`, "content-type": "application/json", accept: "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  };
  const ac = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, rej) => {
    timer = setTimeout(() => { ac.abort(); rej(new BoardError("board timed out")); }, TIMEOUT_MS);
  });
  let res: Response;
  try {
    const url = `${cfg.url}${path}`;
    const req = ctx.deps.board
      ? ctx.deps.board.fetch(new Request(url, { ...init, signal: ac.signal }) as never)
      : ctx.deps.fetch(url, { ...init, signal: ac.signal });
    res = await Promise.race([req, timeout]);
    const text = await Promise.race([res.text(), timeout]);
    let data: unknown;
    try { data = JSON.parse(text); } catch { data = undefined; }
    if (!res.ok) {
      const raw = isObj(data) && typeof data.error === "string" && data.error ? data.error : res.statusText;
      const msg = (cfg.token ? raw.split(cfg.token).join("***") : raw).slice(0, 200);
      throw new BoardError(`board ${res.status}: ${msg}`, res.status);
    }
    if (!isObj(data)) throw invalid();
    return data;
  } catch (e) {
    if (e instanceof BoardError) throw e;
    if (e instanceof DOMException && e.name === "AbortError") throw new BoardError("board timed out");
    throw new BoardError("board unreachable");
  } finally {
    clearTimeout(timer);
  }
}

export async function createCard(
  ctx: Ctx,
  cfg: BoardConfig,
  input: { text: string; source: "telegram"; external_id?: string },
): Promise<{ card: BoardCard; sorted: boolean }> {
  const d = await call(ctx, cfg, "POST", "/api/cards", input);
  if (!isCard(d.card)) throw invalid();
  return { card: d.card, sorted: d.sorted === true };
}

export async function patchCard(
  ctx: Ctx,
  cfg: BoardConfig,
  id: string,
  patch: { board_id?: string; archived?: boolean },
): Promise<BoardCard> {
  let d: Record<string, unknown>;
  try {
    d = await call(ctx, cfg, "PATCH", `/api/cards/${encodeURIComponent(id)}`, patch);
  } catch (e) {
    // A 4xx usually means the cached board list is stale (a board was archived or added): refetch it next time.
    if (e instanceof BoardError && e.status !== undefined && e.status >= 400 && e.status < 500) await ctx.store.kvDelete(BOARDS_KEY);
    throw e;
  }
  if (!isCard(d.card)) throw invalid();
  return d.card;
}

export async function listBoards(ctx: Ctx, cfg: BoardConfig): Promise<BoardInfo[]> {
  const now = ctx.now;
  const cached = await ctx.store.kvGet(BOARDS_KEY, now);
  if (cached) {
    try {
      const v = JSON.parse(cached);
      if (Array.isArray(v) && v.every(isBoard)) return v;
    } catch { /* refetch */ }
  }
  const d = await call(ctx, cfg, "GET", "/api/boards");
  if (!Array.isArray(d.boards) || !d.boards.every(isBoard)) throw invalid();
  const boards = d.boards.map((b) => ({ id: b.id, name: b.name }));
  await ctx.store.kvPut(BOARDS_KEY, JSON.stringify(boards), BOARDS_TTL, now);
  return boards;
}

export async function boardDigest(ctx: Ctx, cfg: BoardConfig): Promise<BoardDigest> {
  const d = await call(ctx, cfg, "GET", "/api/digest");
  if (!Array.isArray(d.doing) || !d.doing.every(isCard) || !Array.isArray(d.todo)) throw invalid();
  const todo = d.todo;
  if (!todo.every((t) => isObj(t) && typeof t.board === "string" && typeof t.count === "number")) throw invalid();
  return { doing: d.doing, todo: todo as BoardDigest["todo"] };
}
