import type { OutButton } from "tgnotify/core";
import { GoogleAuthError } from "../../auth/google";
import type { Ctx, Module, Section } from "../../core/module";
import { sendSafe } from "../../core/send";
import { localDayRange, localParts } from "../../core/time";
import { esc } from "../../web/html";
import { type Connection, googleEvents, listCalendars, listConnections } from "./google";
import { parseIcs } from "./ical";
import type { CalEvent } from "./types";

export type { CalEvent } from "./types";

const CACHE_KEY = "cal:today";
const CACHE_TTL = 300;

export function icalSources(raw: string): { label: string; url: string }[] {
  return raw.split("\n").map((l) => l.trim()).filter(Boolean).map((l) => {
    const i = l.indexOf("|");
    const label = i >= 0 ? l.slice(0, i).trim() : "Calendar";
    const url = (i >= 0 ? l.slice(i + 1) : l).trim().replace(/^webcal:\/\//i, "https://");
    return { label: label || "Calendar", url };
  }).filter((s) => /^https?:\/\//i.test(s.url));
}

/** What the cache was built from: a changed connection, calendar choice or feed list means it is stale. */
function setupKey(conns: Connection[], icalRaw: string): string {
  return JSON.stringify([conns.map((c) => [c.email, c.calendars, c.status]), icalRaw]);
}

/** Today's timed, accepted events from every source, merged and sorted. One broken source never hides the others. */
export async function todayEvents(ctx: Ctx, conns?: Connection[]): Promise<{ events: CalEvent[]; warnings: string[]; sources: number }> {
  const range = localDayRange(ctx.local.date, ctx.tz);
  const all: CalEvent[] = [];
  const warnings: string[] = [];
  let sources = 0;
  const connections = conns ?? await listConnections(ctx);
  const icalRaw = await ctx.setting("calendar", "ical_sources");

  for (const conn of connections) {
    sources++;
    if (conn.status === "reconnect") { warnings.push(`⚠️ ${conn.email}: reconnect in setup`); continue; }
    try {
      all.push(...(await googleEvents(ctx, conn, range)));
    } catch (err) {
      ctx.log(`calendar ${conn.email}: ${err instanceof Error ? err.message : String(err)}`);
      warnings.push(err instanceof GoogleAuthError ? `⚠️ ${conn.email}: reconnect in setup` : `⚠️ ${conn.email}: couldn't load calendar`);
    }
  }
  for (const src of icalSources(icalRaw)) {
    sources++;
    try {
      const res = await ctx.deps.fetch(src.url, { signal: AbortSignal.timeout(8000) });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      all.push(...parseIcs(await res.text(), src.label, range, ctx.tz, ctx.env.OWNER_EMAIL));
    } catch (err) {
      ctx.log(`calendar ical ${src.label}: ${err instanceof Error ? err.message : String(err)}`);
      warnings.push(`⚠️ ${src.label}: couldn't load calendar feed`);
    }
  }

  const seen = new Set<string>();
  const events = all
    .filter((e) => !e.allDay && !e.declined && e.start < range.end && e.end > range.start)
    .sort((a, b) => a.start.getTime() - b.start.getTime() || a.title.localeCompare(b.title))
    .filter((e) => { const k = `${e.start.getTime()}|${e.title.toLowerCase()}`; if (seen.has(k)) return false; seen.add(k); return true; });
  await ctx.store.kvPut(CACHE_KEY, JSON.stringify({ date: ctx.local.date, setup: setupKey(connections, icalRaw), events, warnings, sources }), CACHE_TTL, ctx.now);
  return { events, warnings, sources };
}

/** todayEvents, served from a 5-minute cache: the ping and the digest must not refetch every time. */
async function cachedToday(ctx: Ctx): Promise<{ events: CalEvent[]; warnings: string[]; sources: number }> {
  const raw = await ctx.store.kvGet(CACHE_KEY, ctx.now);
  const conns = await listConnections(ctx);
  if (raw) {
    try {
      const c = JSON.parse(raw) as { date: string; setup?: string; warnings?: string[]; sources?: number; events: (Omit<CalEvent, "start" | "end"> & { start: string; end: string })[] };
      if (c.date === ctx.local.date && c.setup === setupKey(conns, await ctx.setting("calendar", "ical_sources"))) {
        return { events: c.events.map((e) => ({ ...e, start: new Date(e.start), end: new Date(e.end) })), warnings: c.warnings ?? [], sources: c.sources ?? 1 };
      }
    } catch { /* refetch */ }
  }
  return todayEvents(ctx, conns);
}

const hm = (ctx: Ctx, d: Date) => localParts(d, ctx.tz).time;
const joinLabel = (title: string) => `Join ${title.length > 28 ? `${title.slice(0, 27)}…` : title}`;

async function section(ctx: Ctx): Promise<Section> {
  const { events, warnings, sources } = await cachedToday(ctx);
  const lines = events.map((e) => `${hm(ctx, e.start)}–${hm(ctx, e.end)}  ${e.title}  (${e.source})`);
  if (!lines.length) lines.push(sources ? "No meetings 🎉" : "no calendars connected — add one in setup");
  lines.push(...warnings);
  const buttons: OutButton[][] = events.filter((e) => e.link && e.end > ctx.now).slice(0, 3).map((e) => [{ label: joinLabel(e.title), url: e.link! }]);
  return buttons.length ? { heading: "📅 Today", lines, buttons } : { heading: "📅 Today", lines };
}

async function ping(ctx: Ctx): Promise<void> {
  const n = Number(await ctx.setting("calendar", "ping_minutes"));
  const mins = Number.isFinite(n) && n > 0 ? n : 10;
  const horizon = ctx.now.getTime() + mins * 60_000;
  for (const e of (await cachedToday(ctx)).events) {
    const s = e.start.getTime();
    if (s <= ctx.now.getTime() || s > horizon) continue;
    const key = `ping:${e.id}:${e.start.toISOString()}`;
    if (await ctx.store.kvGet(key, ctx.now)) continue;
    await ctx.store.kvPut(key, "1", 86400, ctx.now);
    const left = Math.max(1, Math.round((s - ctx.now.getTime()) / 60_000));
    await sendSafe(ctx, { text: `⏰ in ${left} min: ${e.title}`, ...(e.link ? { buttons: [[{ label: "Join", url: e.link }]] } : {}) });
  }
}

async function connectionsHtml(ctx: Ctx, hidden: string): Promise<string> {
  const rows: string[] = [];
  for (const c of await listConnections(ctx)) {
    let cals = "";
    if (c.status === "ok") {
      try {
        const list = await listCalendars(ctx, c.email);
        cals = list.map((x) => `<label class="inline"><input type="checkbox" name="calendars" value="${esc(x.id)}" ${c.calendars.includes(x.id) || (x.id === c.email && c.calendars.includes("primary")) ? "checked" : ""}> ${esc(x.summary)}</label>`).join("");
      } catch {
        cals = `<p class="muted">Couldn't list calendars right now.</p>`;
      }
    }
    const status = c.status === "ok" ? `<span class="ok">connected</span>` : `<span class="err">needs reconnecting</span> · <a href="/auth/google/start?cal=1&hint=${encodeURIComponent(c.email)}">Reconnect</a>`;
    rows.push(`<form method="post" class="card">${hidden}<input type="hidden" name="action" value="calendar:save"><input type="hidden" name="email" value="${esc(c.email)}">
      <p><strong>${esc(c.email)}</strong> — ${status}</p>
      <label>Label <input type="text" name="label" value="${esc(c.label)}"></label>${cals}
      <button class="primary">Save</button> <button name="remove" value="1">Disconnect</button></form>`);
  }
  return `<h3>Google calendars</h3>${rows.join("")}<p><a class="btn" href="/auth/google/start?cal=1">Connect a Google account</a></p>
    <p class="muted">Connect any Google account (work or personal). If your work account blocks third-party apps, paste its secret iCal link above instead.</p>`;
}

export const calendarModule: Module = {
  id: "calendar",
  title: "Calendar",
  enabledByDefault: true,
  settings: [
    { key: "ical_sources", label: "iCal feeds", type: "textarea", help: "One per line: Label | https://…/basic.ics (Google: Settings → calendar → Secret address in iCal format)" },
    { key: "ping_minutes", label: "Ping before meetings (minutes)", type: "number", default: "10" },
  ],
  schedules: [{ id: "ping", every: 1 }],
  async runSchedule(ctx, id) { if (id === "ping") await ping(ctx); },
  digest: section,
  commands: [{
    name: "today", description: "Today's meetings",
    async run(ctx) { const s = await section(ctx); await sendSafe(ctx, { sections: [{ heading: s.heading, lines: s.lines }], buttons: s.buttons }); },
  }],
  setupHtml: connectionsHtml,
  async setupAction(ctx, action, form) {
    if (action !== "save") return "Unknown calendar action.";
    const email = String(form.get("email") ?? "").toLowerCase();
    if (!email) return "Missing account.";
    if (form.get("remove")) {
      await ctx.env.DB.prepare("DELETE FROM google_connections WHERE email = ?").bind(email).run();
      await ctx.store.deleteSecret(`google.refresh.${email}`);
      return null;
    }
    const label = String(form.get("label") ?? "").trim() || email.split("@")[1] || email;
    const calendars = form.getAll("calendars").map(String).filter(Boolean);
    await ctx.env.DB.prepare("UPDATE google_connections SET label = ?, calendars = ? WHERE email = ?")
      .bind(label, JSON.stringify(calendars.length ? calendars : ["primary"]), email).run();
    return null;
  },
};
