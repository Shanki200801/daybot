import type { Ctx } from "../../core/module";

/** Strata is the owner's learning app that replaced daybot's lessons; this is the one place its address lives. */
export const STRATA_BASE = "https://strata-learn.vercel.app";
export const STRATA_TODAY = `${STRATA_BASE}/today`;
export const STRATA_QUIZ = `${STRATA_BASE}/quiz`;
export const STRATA_LIBRARY = `${STRATA_BASE}/library`;
export const strataLesson = (id: string) => `${STRATA_BASE}/learn/${encodeURIComponent(id)}`;

const TIMEOUT_MS = 5000;

/** The response is untrusted: only the quiz number is read, and only if it is a positive integer. */
export function parseQuizNumber(body: unknown): number | null {
  const n = (body as { number?: unknown } | null)?.number;
  return typeof n === "number" && Number.isInteger(n) && n > 0 ? n : null;
}

/** Today's daily quiz number for the owner's local date, or null on any failure. */
export async function fetchQuizNumber(ctx: Ctx): Promise<number | null> {
  try {
    const res = await ctx.deps.fetch(`${STRATA_BASE}/api/public/today-quiz?date=${ctx.local.date}`, {
      headers: { accept: "application/json" },
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (res.status !== 200) {
      ctx.log(`study: strata HTTP ${res.status}`);
      return null;
    }
    const n = parseQuizNumber(await res.json());
    if (n === null) ctx.log("study: strata bad response shape");
    return n;
  } catch (err) {
    ctx.log(`study: strata ${err instanceof Error ? err.name : "error"}`);
    return null;
  }
}
