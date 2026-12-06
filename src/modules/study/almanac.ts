import type { OutMessage } from "tgnotify/core";
import type { Ctx } from "../../core/module";
import { esc } from "../../web/html";

/** Almanac is the owner's own learning app; this is the one place its address lives. */
export const ALMANAC_BASE = "https://almanac-learn.vercel.app";
export const ALMANAC_DASHBOARD = `${ALMANAC_BASE}/dashboard`;
const TIMEOUT_MS = 5000;
const MAX_TEXT = 120;

export interface AlmanacSubject { title: string; category: string; estimatedMinutes: number }

const text = (v: unknown): v is string => typeof v === "string" && v.trim().length > 0;

/** The response is untrusted: only these three fields are read, and only if they have the right shape. */
export function parseSubject(body: unknown): AlmanacSubject | null {
  const s = (body as { subject?: Record<string, unknown> } | null)?.subject;
  if (!s || typeof s !== "object") return null;
  const { title, category, estimatedMinutes } = s;
  if (!text(title) || !text(category)) return null;
  if (typeof estimatedMinutes !== "number" || !Number.isFinite(estimatedMinutes) || estimatedMinutes <= 0) return null;
  return { title: title.trim().slice(0, MAX_TEXT), category: category.trim().slice(0, MAX_TEXT), estimatedMinutes: Math.round(estimatedMinutes) };
}

/** Almanac schedules by UTC calendar date, not the owner's local date. */
export const utcDate = (d: Date) => d.toISOString().slice(0, 10);

export const almanacEnabled = async (ctx: Ctx) => (await ctx.setting("study", "almanac")) !== "off";

export interface AlmanacDetail extends AlmanacSubject { difficulty: string | null; description: string | null; sources: { label: string; url: string }[] }

const MAX_DESC = 600;

/** The extra fields /almanac shows: optional, capped, and http(s)-only links. */
function parseDetail(body: unknown, base: AlmanacSubject): AlmanacDetail {
  const s = (body as { subject?: Record<string, unknown> }).subject!;
  const sources = (Array.isArray(s.sources) ? s.sources : [])
    .filter((x): x is { label: string; url: string } => !!x && typeof x === "object" && text((x as any).label) && typeof (x as any).url === "string" && /^https?:\/\/[^\s"'<>]+$/.test((x as any).url))
    .slice(0, 4)
    .map((x) => ({ label: x.label.trim().slice(0, 40), url: x.url }));
  return {
    ...base,
    difficulty: text(s.difficulty) ? s.difficulty.trim().slice(0, 30) : null,
    description: text(s.description) ? s.description.trim().slice(0, MAX_DESC) : null,
    sources,
  };
}

/** Today's subject, or null on any failure (logged). Never throws. */
export async function fetchSubject(ctx: Ctx): Promise<AlmanacDetail | null> {
  try {
    const res = await ctx.deps.fetch(`${ALMANAC_BASE}/api/public/daily-subject?date=${utcDate(ctx.now)}`, {
      headers: { accept: "application/json" },
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (res.status !== 200) {
      ctx.log(`study: almanac HTTP ${res.status}`);
      return null;
    }
    const body = await res.json();
    const subject = parseSubject(body);
    if (!subject) {
      ctx.log("study: almanac bad response shape");
      return null;
    }
    return parseDetail(body, subject);
  } catch (err) {
    ctx.log(`study: almanac ${err instanceof Error ? err.name : "error"}`);
    return null;
  }
}

/** Today's Almanac topic as an HTML line, or null on any failure. */
export async function almanacLine(ctx: Ctx): Promise<string | null> {
  const s = await fetchSubject(ctx);
  return s ? `📖 Almanac today: ${esc(s.title)} · ${esc(s.category)} · ${s.estimatedMinutes} min` : null;
}

/** The /almanac reply: today's subject in full, or a short apology; always with the dashboard button. */
export async function almanacMessage(ctx: Ctx): Promise<OutMessage> {
  const buttons = [[{ label: "📖 Open Almanac", url: ALMANAC_DASHBOARD }]];
  const s = await fetchSubject(ctx);
  if (!s) return { html: true, title: "📖 Almanac", text: "Couldn't fetch today's subject right now.", buttons };
  const meta = [esc(s.category), s.difficulty ? esc(s.difficulty) : null, `${s.estimatedMinutes} min`].filter(Boolean).join(" · ");
  const lines = [`<b>${esc(s.title)}</b>`, meta];
  if (s.description) lines.push("", esc(s.description));
  if (s.sources.length) lines.push("", s.sources.map((x) => `<a href="${esc(x.url)}">${esc(x.label)}</a>`).join(" · "));
  return { html: true, title: "📖 Almanac today", text: lines.join("\n"), buttons };
}
