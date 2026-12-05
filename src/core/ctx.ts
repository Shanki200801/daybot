import type { Transport } from "tgnotify/core";
import { DEFAULT_MODEL, makeAi, nullAi, type Ai } from "../ai/models";
import { transportFor } from "../chat/telegram";
import type { Deps, Env } from "../env";
import { redact } from "./crypto";
import type { Ctx } from "./module";
import { moduleById } from "./registry";
import { Store } from "./store";
import { localParts } from "./time";

export const DEFAULT_TZ = "Asia/Kolkata";
/** Outbound fetches per invocation. Workers Free allows 50 subrequests; the rest is kept for sending chat messages. */
export const FETCH_BUDGET = 40;

/**
 * A Store that loads all settings in one query (D1 queries per invocation are limited too)
 * and remembers every secret it decrypts, so ctx.log can redact them.
 */
class CtxStore extends Store {
  private settings = new Map<string, string>();
  constructor(db: D1Database, appKey: string, private readonly seen: string[]) { super(db, appKey); }
  async load(db: D1Database): Promise<void> {
    const { results } = await db.prepare("SELECT module, key, value FROM settings").all<{ module: string; key: string; value: string }>();
    for (const r of results) this.settings.set(`${r.module}\u0000${r.key}`, r.value);
  }
  override async get(module: string, key: string): Promise<string | null> {
    return this.settings.get(`${module}\u0000${key}`) ?? null;
  }
  override async getAll(module: string): Promise<Record<string, string>> {
    const out: Record<string, string> = {};
    for (const [k, v] of this.settings) { const [m, key] = k.split("\u0000"); if (m === module) out[key] = v; }
    return out;
  }
  override async set(module: string, key: string, value: string): Promise<void> {
    await super.set(module, key, value);
    this.settings.set(`${module}\u0000${key}`, value);
  }
  override async getSecret(key: string): Promise<string | null> {
    const v = await super.getSecret(key);
    if (v) this.seen.push(v);
    return v;
  }
}

function budgeted(f: typeof fetch, limit: number): typeof fetch {
  let used = 0;
  return ((input: RequestInfo | URL, init?: RequestInit) => {
    if (used >= limit) return Promise.reject(new Error(`subrequest budget of ${limit} reached`));
    used++;
    return f(input, init);
  }) as typeof fetch;
}

/** Built on first use, so a tick that sends nothing never decrypts the bot token. */
function lazyTransport(make: () => Promise<Transport>): Transport {
  let t: Promise<Transport> | null = null;
  const get = () => (t ??= make());
  return {
    name: "lazy",
    capabilities: { freeText: true, maxButtonsPerRow: 8 },
    send: async (m, c) => (await get()).send(m, c),
    edit: async (r, m) => (await get()).edit(r, m),
    parse: async (req) => (await get()).parse(req),
    ack: async (i, toast) => (await get()).ack(i, toast),
  };
}

export async function buildCtx(env: Env, rawDeps: Deps): Promise<Ctx> {
  const deps: Deps = { ...rawDeps, fetch: budgeted(rawDeps.fetch, FETCH_BUDGET) };
  const seen: string[] = [env.APP_KEY, env.SESSION_SECRET, env.GOOGLE_CLIENT_SECRET];
  const store = new CtxStore(env.DB, env.APP_KEY, seen);
  await store.load(env.DB);
  let tz = (await store.get("core", "timezone")) || DEFAULT_TZ;
  try { new Intl.DateTimeFormat("en-US", { timeZone: tz }); } catch { tz = DEFAULT_TZ; }
  const now = deps.now();
  const { date, time } = localParts(now, tz);
  const transport = deps.transport ?? lazyTransport(() => transportFor(env, store, deps));

  const setting = async (module: string, key: string): Promise<string> => {
    const v = await store.get(module, key);
    if (v !== null) return v;
    const spec = moduleById(module)?.settings.find((f) => f.key === key);
    return spec && "default" in spec && spec.default !== undefined ? spec.default : "";
  };

  const log = (msg: string) => console.log(redact(msg, seen));
  const aiOn = (await store.get("ai", "enabled")) !== "off";
  let real: Promise<Ai> | null = null;
  const ai: Ai = !aiOn ? nullAi : {
    async complete(system, user, opts) {
      real ??= (async () => {
        const token = (await store.getSecret("ai.token")) ?? (await store.getSecret("github.personal_token"));
        return makeAi(deps, token, (await store.get("ai", "model")) || DEFAULT_MODEL, log);
      })();
      return (await real).complete(system, user, opts);
    },
  };

  return {
    env, deps, store, tz, now, local: { date, time }, transport, setting,
    async enabled(moduleId) {
      const v = await store.get(moduleId, "enabled");
      if (v === "on") return true;
      if (v === "off") return false;
      return moduleById(moduleId)?.enabledByDefault ?? true;
    },
    ai,
    log,
  };
}
