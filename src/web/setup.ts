import { requireOwner } from "../auth/google";
import { cookieValue, SESSION_COOKIE } from "../auth/session";
import { connectTelegram } from "../chat/telegram";
import { hmac, safeEqual } from "../core/crypto";
import { buildCtx, DEFAULT_TZ } from "../core/ctx";
import type { Ctx, FieldSpec, Module } from "../core/module";
import { modules as registered } from "../core/registry";
import { rebaseDailyRuns } from "../core/scheduler";
import type { Deps, Env } from "../env";
import { esc, page } from "./html";

/** Bound to the sign-in session cookie, so it changes with every sign-in and dies with the session. */
export const csrfToken = (env: Env, req: Request) => hmac(env.SESSION_SECRET, `csrf:${cookieValue(req, SESSION_COOKIE) ?? ""}`);

const validTz = (tz: string) => { try { new Intl.DateTimeFormat("en-US", { timeZone: tz }); return true; } catch { return false; } };

export async function getSetup(req: Request, env: Env, deps: Deps, mods: Module[] = registered, notice?: { error: string; status: number }): Promise<Response> {
  const owner = await requireOwner(req, env, deps);
  if (owner instanceof Response) return owner;
  const ctx = await buildCtx(env, { ...deps, transport: deps.transport ?? quiet });
  const csrf = await csrfToken(env, req);
  const saved = new URL(req.url).searchParams.get("saved");
  const hidden = `<input type="hidden" name="csrf" value="${esc(csrf)}">`;

  const parts: string[] = [
    `<nav><a href="/board">Board</a><a href="/logout">Sign out</a></nav><h1>daybot setup</h1>`,
    notice ? `<p class="err">${esc(notice.error)}</p>` : saved ? `<p class="ok">Saved ✓ (${esc(saved)})</p>` : "",
    await chatCard(ctx, hidden),
    `<form method="post" class="card"><h2>General</h2>${hidden}<input type="hidden" name="module" value="core">
      <label>Timezone <input type="text" name="timezone" value="${esc(ctx.tz)}"><small>IANA name, e.g. ${DEFAULT_TZ}</small></label>
      <button class="primary">Save</button></form>`,
  ];
  for (const m of mods) parts.push(await moduleCard(ctx, m, hidden));
  return page("daybot setup", parts.join("\n"), notice?.status ?? 200);
}

async function chatCard(ctx: Ctx, hidden: string): Promise<string> {
  const hasToken = await ctx.store.hasSecret("telegram.token");
  const username = await ctx.store.get("telegram", "username");
  const chat = await ctx.store.get("telegram", "chat_id");
  let status = `<p class="muted">Create a bot with <a href="https://t.me/BotFather">@BotFather</a>, paste its token, then press Connect.</p>`;
  if (hasToken && chat) status = `<p class="ok">Connected to @${esc(username ?? "")}, linked to your chat ✓</p>`;
  else if (hasToken) {
    const code = await ctx.store.kvGet("tg:link", ctx.now);
    status = code
      ? `<p>Bot @${esc(username ?? "")} is connected. Open it in Telegram and send <code>/start ${esc(code)}</code> within 10 minutes.</p>`
      : `<p class="err">The link code expired. Press Connect again for a new one.</p>`;
  }
  return `<form method="post" class="card"><h2>Chat (Telegram)</h2>${status}${hidden}<input type="hidden" name="action" value="telegram">
    <label>Bot token <input type="password" name="token" autocomplete="off" placeholder="${hasToken ? "•••• saved" : "123456:ABC…"}"></label>
    <button class="primary">Connect</button></form>`;
}

async function moduleCard(ctx: Ctx, m: Module, hidden: string): Promise<string> {
  const on = await ctx.enabled(m.id);
  const fields: string[] = [];
  for (const f of m.settings) fields.push(await field(ctx, m.id, f));
  const extra = m.setupHtml ? await m.setupHtml(ctx, hidden) : "";
  return `<section class="card"><form method="post"><h2>${esc(m.title)}</h2>${hidden}<input type="hidden" name="module" value="${esc(m.id)}">
    <label class="inline"><input type="checkbox" name="enabled" ${on ? "checked" : ""}> Enabled</label>
    ${fields.join("\n")}
    <button class="primary">Save</button></form>${extra}</section>`;
}

async function field(ctx: Ctx, mod: string, f: FieldSpec): Promise<string> {
  const name = esc(f.key);
  const help = "help" in f && f.help ? `<small>${esc(f.help)}</small>` : "";
  if (f.type === "secret") {
    const has = await ctx.store.hasSecret(`${mod}.${f.key}`);
    const clear = has ? `<label class="inline"><input type="checkbox" name="clear.${name}"> Remove saved ${esc(f.label.toLowerCase())}</label>` : "";
    return `<label>${esc(f.label)} <input type="password" name="${name}" autocomplete="off" placeholder="${has ? "•••• saved" : ""}">${help}</label>${clear}`;
  }
  const v = await ctx.setting(mod, f.key);
  // What the page showed: on save, an untouched field is not written back over a newer value.
  const orig = `<input type="hidden" name="orig.${name}" value="${esc(v)}">`;
  if (f.type === "toggle") return `<label class="inline"><input type="checkbox" name="${name}" ${v === "on" ? "checked" : ""}> ${esc(f.label)}</label>${help}`;
  if (f.type === "select") {
    const opts = f.options.map((o) => `<option ${o === v ? "selected" : ""}>${esc(o)}</option>`).join("");
    return `<label>${esc(f.label)} <select name="${name}">${opts}</select>${help}</label>${orig}`;
  }
  if (f.type === "textarea") return `<label>${esc(f.label)} <textarea name="${name}" rows="4">${esc(v)}</textarea>${help}</label>${orig}`;
  return `<label>${esc(f.label)} <input type="${f.type}" name="${name}" value="${esc(v)}">${help}</label>${orig}`;
}

function realDate(v: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(v)) return false;
  const d = new Date(`${v}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v;
}

function invalid(f: FieldSpec, v: string): string | null {
  if (!v) return null;
  if (f.type === "time" && !/^([01]\d|2[0-3]):[0-5]\d$/.test(v)) return `${f.label}: use HH:MM (24-hour).`;
  if (f.type === "date" && !realDate(v)) return `${f.label}: use a date like 2026-12-03.`;
  if (f.type === "number" && !/^-?\d+(\.\d+)?$/.test(v)) return `${f.label}: must be a number.`;
  if (f.type === "url" && !/^https?:\/\//i.test(v)) return `${f.label}: must start with https://`;
  if (f.type === "select" && !f.options.includes(v)) return `${f.label}: pick one of the options.`;
  return null;
}

export async function postSetup(req: Request, env: Env, deps: Deps, mods: Module[] = registered): Promise<Response> {
  const owner = await requireOwner(req, env, deps);
  if (owner instanceof Response) return owner;
  const form = await req.formData();
  const csrf = String(form.get("csrf") ?? "");
  if (!csrf || !safeEqual(csrf, await csrfToken(env, req))) return page("daybot", "<p>Form expired. Reload the setup page and try again.</p>", 403);

  const ctx = await buildCtx(env, { ...deps, transport: deps.transport ?? quiet });
  const str = (k: string) => String(form.get(k) ?? "").trim();
  const fail = (error: string) => getSetup(new Request(req.url, { headers: req.headers }), env, deps, mods, { error, status: 400 });
  const done = (what: string) => new Response(null, { status: 303, headers: { location: `/setup?saved=${encodeURIComponent(what)}` } });

  if (str("action") === "telegram") {
    const token = str("token");
    if (!token) return fail("Paste the bot token from @BotFather.");
    const origin = (await ctx.store.get("core", "public_url")) || new URL(req.url).origin;
    try {
      const r = await connectTelegram(env, deps, ctx.store, token, origin, mods);
      await ctx.store.set("telegram", "username", r.username);
      await ctx.env.DB.prepare("DELETE FROM settings WHERE module = 'telegram' AND key = 'chat_id'").run();
    } catch (err) {
      return fail(`Telegram: ${err instanceof Error ? err.message : String(err)}`);
    }
    return done("telegram");
  }

  const action = str("action");
  const sep = action.indexOf(":");
  if (sep > 0) {
    const m = mods.find((x) => x.id === action.slice(0, sep));
    if (!m?.setupAction) return fail("Unknown action.");
    const err = await m.setupAction(ctx, action.slice(sep + 1), form);
    return err ? fail(err) : done(m.id);
  }

  const modId = str("module");
  if (modId === "core") {
    const tz = str("timezone") || DEFAULT_TZ;
    if (!validTz(tz)) return fail(`Unknown timezone "${tz}".`);
    if (tz !== ctx.tz) await rebaseDailyRuns(env.DB, ctx.tz, tz, ctx.now);
    await ctx.store.set("core", "timezone", tz);
    return done("core");
  }

  const m = mods.find((x) => x.id === modId);
  if (!m) return fail("Unknown section.");
  for (const f of m.settings) {
    if (f.type === "secret" || f.type === "toggle") continue;
    const err = invalid(f, str(f.key));
    if (err) return fail(err);
  }
  await ctx.store.set(m.id, "enabled", form.has("enabled") ? "on" : "off");
  for (const f of m.settings) {
    if (f.type === "secret") {
      if (form.has(`clear.${f.key}`)) await ctx.store.deleteSecret(`${m.id}.${f.key}`);
      else await ctx.store.setSecret(`${m.id}.${f.key}`, str(f.key)); // blank keeps the saved secret
    } else if (f.type === "toggle") await ctx.store.set(m.id, f.key, form.has(f.key) ? "on" : "off");
    else {
      const v = f.type === "textarea" ? String(form.get(f.key) ?? "") : str(f.key);
      const shown = form.get(`orig.${f.key}`);
      if (shown !== null && (f.type === "textarea" ? String(shown) : String(shown).trim()) === v) continue; // untouched
      await ctx.store.set(m.id, f.key, v);
    }
  }
  return done(m.id);
}

/** The setup page never sends chat messages. */
const quiet = {
  name: "none", capabilities: { freeText: true, maxButtonsPerRow: 8 },
  send: async () => { throw new Error("no sending from the setup page"); },
  edit: async () => {}, parse: async () => null, ack: async () => {},
};
