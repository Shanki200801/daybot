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

/** Today's Almanac topic as an HTML line, or null on any failure (logged). Never throws. */
export async function almanacLine(ctx: Ctx): Promise<string | null> {
  try {
    const res = await ctx.deps.fetch(`${ALMANAC_BASE}/api/public/daily-subject?date=${utcDate(ctx.now)}`, {
      headers: { accept: "application/json" },
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (res.status !== 200) {
      ctx.log(`study: almanac HTTP ${res.status}`);
      return null;
    }
    const subject = parseSubject(await res.json());
    if (!subject) {
      ctx.log("study: almanac bad response shape");
      return null;
    }
    return `📖 Almanac today: ${esc(subject.title)} · ${esc(subject.category)} · ${subject.estimatedMinutes} min`;
  } catch (err) {
    ctx.log(`study: almanac ${err instanceof Error ? err.name : "error"}`);
    return null;
  }
}
