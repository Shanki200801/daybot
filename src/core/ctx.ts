import { DEFAULT_MODEL, makeAi, nullAi } from "../ai/models";
import { transportFor } from "../chat/telegram";
import type { Deps, Env } from "../env";
import { redact } from "./crypto";
import type { Ctx } from "./module";
import { moduleById } from "./registry";
import { Store } from "./store";
import { localParts } from "./time";

export const DEFAULT_TZ = "Asia/Kolkata";

/** A Store that remembers every secret it decrypts, so ctx.log can redact them. */
class TrackingStore extends Store {
  constructor(db: D1Database, appKey: string, private readonly seen: string[]) { super(db, appKey); }
  override async getSecret(key: string): Promise<string | null> {
    const v = await super.getSecret(key);
    if (v) this.seen.push(v);
    return v;
  }
}

export async function buildCtx(env: Env, deps: Deps): Promise<Ctx> {
  const seen: string[] = [env.APP_KEY, env.SESSION_SECRET, env.GOOGLE_CLIENT_SECRET];
  const store = new TrackingStore(env.DB, env.APP_KEY, seen);
  let tz = (await store.get("core", "timezone")) || DEFAULT_TZ;
  try { new Intl.DateTimeFormat("en-US", { timeZone: tz }); } catch { tz = DEFAULT_TZ; }
  const now = deps.now();
  const { date, time } = localParts(now, tz);
  const transport = await transportFor(env, store, deps);

  const setting = async (module: string, key: string): Promise<string> => {
    const v = await store.get(module, key);
    if (v !== null) return v;
    const spec = moduleById(module)?.settings.find((f) => f.key === key);
    return spec && "default" in spec && spec.default !== undefined ? spec.default : "";
  };

  const log = (msg: string) => console.log(redact(msg, seen));
  const aiOn = (await store.get("ai", "enabled")) !== "off";
  const aiToken = aiOn ? ((await store.getSecret("ai.token")) ?? (await store.getSecret("github.personal_token"))) : null;
  const ai = aiOn ? makeAi(deps, aiToken, (await store.get("ai", "model")) || DEFAULT_MODEL, log) : nullAi;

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
