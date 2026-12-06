import type { Incoming, OutMessage, Transport } from "tgnotify/core";
import { TelegramTransport } from "tgnotify/telegram";
import { buildCtx } from "../core/ctx";
import { randomId, redact, safeEqual } from "../core/crypto";
import type { Ctx, Module } from "../core/module";
import { modules as registered } from "../core/registry";
import type { Store } from "../core/store";
import type { Deps, Env } from "../env";

const API = "https://api.telegram.org";
const LINK_KEY = "tg:link";
const LINK_TTL = 600;
const COMMANDS_KEY = "tg:commands";

/** deps.transport when injected (tests); otherwise Telegram from the owner's stored settings. */
export async function transportFor(_env: Env, store: Store, deps: Deps): Promise<Transport> {
  if (deps.transport) return deps.transport;
  return (await telegramFromStore(store)) ?? unconfigured;
}

async function telegramFromStore(store: Store): Promise<TelegramTransport | null> {
  const token = await store.getSecret("telegram.token");
  const webhookSecret = await store.getSecret("telegram.webhook_secret");
  if (!token || !webhookSecret) return null;
  const chatId = (await store.get("telegram", "chat_id")) || undefined;
  return new TelegramTransport({ token, webhookSecret, chatId });
}

/** Stands in until the bot is set up: sending fails loudly, parsing accepts nothing. */
const unconfigured: Transport = {
  name: "none",
  capabilities: { freeText: true, maxButtonsPerRow: 8 },
  send: async () => { throw new Error("telegram is not set up yet"); },
  edit: async () => { throw new Error("telegram is not set up yet"); },
  parse: async () => null,
  ack: async () => {},
};

async function botApi<T>(deps: Deps, token: string, method: string, params: Record<string, unknown> = {}): Promise<T> {
  let res: Response;
  try {
    res = await deps.fetch(`${API}/bot${token}/${method}`, {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(params),
    });
  } catch (err) {
    throw new Error(redact(`telegram ${method}: ${err instanceof Error ? err.message : String(err)}`, [token]));
  }
  let body: { ok?: boolean; result?: T; description?: string } = {};
  try { body = await res.json(); } catch { /* non-JSON */ }
  if (!res.ok || !body.ok) throw new Error(redact(`telegram ${method}: ${body.description ?? `HTTP ${res.status}`}`, [token]));
  return body.result as T;
}

export function allCommands(mods: Module[]): { command: string; description: string }[] {
  const out = [{ command: "help", description: "What I can do" }];
  for (const m of mods) for (const c of m.commands ?? []) out.push({ command: c.name, description: c.description });
  return out;
}

async function commandsHash(mods: Module[]): Promise<string> {
  const data = new TextEncoder().encode(JSON.stringify(allCommands(mods)));
  const digest = await crypto.subtle.digest("SHA-256", data);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/**
 * Keeps Telegram's command menu in step with the registered commands: calls setMyCommands only when
 * the command list changed since the last successful sync. Never throws; true only if Telegram was called successfully.
 */
export async function syncCommands(ctx: Ctx, mods: Module[] = registered): Promise<boolean> {
  try {
    const token = await ctx.store.getSecret("telegram.token");
    if (!token) return false;
    const hash = await commandsHash(mods);
    if ((await ctx.store.kvGet(COMMANDS_KEY, ctx.now)) === hash) return false;
    await botApi(ctx.deps, token, "setMyCommands", { commands: allCommands(mods) });
    await ctx.store.kvPut(COMMANDS_KEY, hash, null, ctx.now);
    return true;
  } catch (err) {
    ctx.log(`command sync failed: ${err instanceof Error ? err.message : String(err)}`);
    return false;
  }
}

/** Validates the token, stores it, registers the webhook and returns a one-time link code (10 min). */
export async function connectTelegram(env: Env, deps: Deps, store: Store, token: string, origin: string, mods: Module[] = registered): Promise<{ username: string; linkCode: string }> {
  token = token.trim();
  if (!/^\d+:[A-Za-z0-9_-]+$/.test(token)) throw new Error("That doesn't look like a bot token from @BotFather.");
  const me = await botApi<{ username?: string }>(deps, token, "getMe");
  const secret = randomId(24);
  await botApi(deps, token, "setWebhook", {
    url: `${origin}/tg/webhook`, secret_token: secret, allowed_updates: ["message", "callback_query"], drop_pending_updates: true,
  });
  await botApi(deps, token, "setMyCommands", { commands: allCommands(mods) });
  await store.kvPut(COMMANDS_KEY, await commandsHash(mods), null, deps.now());
  await store.setSecret("telegram.token", token);
  await store.setSecret("telegram.webhook_secret", secret);
  const linkCode = randomId(6);
  await store.kvPut(LINK_KEY, linkCode, LINK_TTL, deps.now());
  return { username: me.username ?? "", linkCode };
}

/** Always answers 200 so Telegram never retries; everything unauthenticated is dropped. */
export async function handleTelegramWebhook(req: Request, env: Env, deps: Deps, mods: Module[] = registered): Promise<Response> {
  const ok = () => new Response("ok");
  const probe = await buildCtx(env, { ...deps, transport: deps.transport ?? unconfigured });
  const tg = await telegramFromStore(probe.store);
  if (!tg) return ok();
  const inc = await tg.parse(req);
  if (!inc) return ok();

  const ctx: Ctx = deps.transport ? probe : { ...probe, transport: tg };
  try {
    await dispatch(ctx, inc, mods);
  } catch (err) {
    ctx.log(`webhook ${inc.kind} failed: ${err instanceof Error ? err.message : String(err)}`);
  }
  return ok();
}

const reply = (ctx: Ctx, inc: Incoming, msg: OutMessage) => ctx.transport.send(msg, inc.chat);

async function dispatch(ctx: Ctx, inc: Incoming, mods: Module[]): Promise<void> {
  const linked = await ctx.store.get("telegram", "chat_id");

  if (!linked) {
    if (inc.kind !== "command" || inc.name !== "start") return;
    const code = await ctx.store.kvGet(LINK_KEY, ctx.now);
    if (!code || !inc.args || !safeEqual(inc.args, code)) return;
    await ctx.store.set("telegram", "chat_id", inc.chat);
    await ctx.store.kvDelete(LINK_KEY);
    await reply(ctx, inc, { text: "Linked ✅ I'll send your morning digest here. Send /help to see what I can do." });
    return;
  }
  // A transport locked to the linked chat already drops other chats; this guards injected transports too.
  if (inc.chat !== linked) return;

  if (inc.kind === "command") {
    if (inc.name === "start" || inc.name === "help") {
      await syncCommands(ctx, mods);
      const lines = allCommands(mods).map((c) => `/${c.command} — ${c.description}`);
      await reply(ctx, inc, { title: "daybot", text: lines.join("\n") });
      return;
    }
    for (const m of mods) {
      const c = m.commands?.find((x) => x.name === inc.name);
      if (c) {
        if (!(await ctx.enabled(m.id))) return void (await reply(ctx, inc, { text: `${m.title} is turned off on the setup page.` }));
        return void (await c.run(ctx, inc.args));
      }
    }
    await reply(ctx, inc, { text: "Unknown command. Send /help." });
    return;
  }

  if (inc.kind === "action") {
    const [modId, name, ...rest] = inc.action.split(":");
    const fn = mods.find((m) => m.id === modId)?.actions?.[name ?? ""];
    let toast: string | void = undefined;
    try {
      if (fn) toast = await fn(ctx, rest.join(":"), inc);
    } finally {
      await ctx.transport.ack(inc, toast || undefined);
    }
    return;
  }

  for (const m of mods) {
    if (m.onText && (await ctx.enabled(m.id))) return void (await m.onText(ctx, inc.text));
  }
  await reply(ctx, inc, { text: "I only understand commands right now. Send /help." });
}
