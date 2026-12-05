import { GoogleAuthError, refreshAccess } from "../../auth/google";
import type { Ctx } from "../../core/module";
import { safeUrl } from "../../core/send";
import type { CalEvent, Range } from "./types";

const API = "https://www.googleapis.com/calendar/v3";

export interface Connection { email: string; label: string; calendars: string[]; status: string }

export async function listConnections(ctx: Ctx): Promise<Connection[]> {
  const { results } = await ctx.env.DB.prepare("SELECT email, label, calendars, status FROM google_connections ORDER BY email")
    .all<{ email: string; label: string; calendars: string; status: string }>();
  return results.map((r) => {
    let calendars: string[] = ["primary"];
    try { const c = JSON.parse(r.calendars); if (Array.isArray(c)) calendars = c.map(String); } catch { /* keep default */ }
    return { email: r.email, label: r.label, calendars, status: r.status };
  });
}

async function markReconnect(ctx: Ctx, email: string): Promise<void> {
  await ctx.env.DB.prepare("UPDATE google_connections SET status = 'reconnect' WHERE email = ?").bind(email).run();
}

/** A fresh access token; a dead refresh token flags the connection for reconnecting and rethrows. */
async function access(ctx: Ctx, email: string): Promise<string> {
  const rt = await ctx.store.getSecret(`google.refresh.${email}`);
  try {
    if (!rt) throw new GoogleAuthError("no refresh token");
    return await refreshAccess(ctx.env, ctx.deps, rt);
  } catch (err) {
    if (err instanceof GoogleAuthError) await markReconnect(ctx, email);
    throw err;
  }
}

async function getJson(ctx: Ctx, email: string, token: string, url: string): Promise<any> {
  const res = await ctx.deps.fetch(url, { headers: { authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(8000) });
  if (res.status === 401) { await markReconnect(ctx, email); throw new GoogleAuthError(`google calendar: HTTP 401`); }
  if (!res.ok) throw new Error(`google calendar: HTTP ${res.status}`);
  return res.json();
}

export async function googleEvents(ctx: Ctx, conn: { email: string; label: string; calendars: string[] }, range: Range): Promise<CalEvent[]> {
  const token = await access(ctx, conn.email);
  const out: CalEvent[] = [];
  for (const cal of conn.calendars.length ? conn.calendars : ["primary"]) {
    const u = new URL(`${API}/calendars/${encodeURIComponent(cal)}/events`);
    u.searchParams.set("singleEvents", "true");
    u.searchParams.set("orderBy", "startTime");
    u.searchParams.set("timeMin", range.start.toISOString());
    u.searchParams.set("timeMax", range.end.toISOString());
    u.searchParams.set("maxResults", "250");
    const body = await getJson(ctx, conn.email, token, u.toString());
    for (const it of (body?.items ?? []) as any[]) {
      if (it.status === "cancelled") continue;
      const allDay = !it.start?.dateTime;
      const start = new Date(it.start?.dateTime ?? `${it.start?.date}T00:00:00Z`);
      const end = new Date(it.end?.dateTime ?? `${it.end?.date ?? it.start?.date}T00:00:00Z`);
      if (Number.isNaN(start.getTime())) continue;
      const self = (it.attendees ?? []).find((a: any) => a.self);
      const video = (it.conferenceData?.entryPoints ?? []).find((p: any) => p.entryPointType === "video")?.uri;
      const link = safeUrl(it.hangoutLink) ?? safeUrl(video);
      out.push({
        id: String(it.id), source: conn.label, title: String(it.summary ?? "(no title)"), start, end, allDay,
        declined: self?.responseStatus === "declined", ...(link ? { link: String(link) } : {}),
      });
    }
  }
  return out;
}

export async function listCalendars(ctx: Ctx, email: string): Promise<{ id: string; summary: string }[]> {
  const token = await access(ctx, email);
  const body = await getJson(ctx, email, token, `${API}/users/me/calendarList?minAccessRole=reader`);
  return ((body?.items ?? []) as any[]).map((c) => ({ id: String(c.id), summary: String(c.summaryOverride ?? c.summary ?? c.id) }));
}
