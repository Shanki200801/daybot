import type { OutButton } from "tgnotify/core";
import type { Ctx, Module } from "../../core/module";
import { sendSafe } from "../../core/send";
import { addDays } from "../../core/time";
import { ALMANAC_DASHBOARD, almanacEnabled, almanacLine, almanacMessage } from "./almanac";
import { AGAIN_DAYS, setStatus } from "./data";
import { LESSONS } from "./lessons.gen";
import { STRATA_QUIZ, STRATA_TODAY, fetchQuizNumber } from "./strata";
import type { Lesson } from "./types";

const DEFAULT_TIME = "08:30";
const GONE = "That lesson isn't in the pack any more";

const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
export function dayLabel(date: string): string {
  const [y, m, d] = date.split("-").map(Number);
  return `${WEEKDAYS[new Date(Date.UTC(y, m - 1, d)).getUTCDay()]} ${d} ${MONTHS[m - 1]}`;
}

/** Got it / Again, from a button on a past lesson message. Returns the confirmation, or null for an unknown lesson. */
export async function markLesson(ctx: Ctx, lessons: readonly Lesson[], id: string, what: "got" | "again"): Promise<string | null> {
  if (!lessons.some((l) => l.id === id)) return null;
  const due = what === "again" ? addDays(ctx.local.date, AGAIN_DAYS) : null;
  await setStatus(ctx.env.DB, id, what, due, ctx.now, ctx.local.date);
  return due ? `🔁 Again on ${dayLabel(due)}` : "✅ Got it";
}

/**
 * The morning (and /study) message: a pointer to Strata, which now holds the lessons, quick
 * questions and daily quiz. The quiz number and the Almanac line are optional extras.
 */
async function deliver(ctx: Ctx): Promise<void> {
  const [quiz, almanac] = await Promise.all([
    fetchQuizNumber(ctx),
    (async () => ((await almanacEnabled(ctx)) ? { line: await almanacLine(ctx) } : null))(),
  ]);
  const links: OutButton[] = [
    { label: "📖 Open today", url: STRATA_TODAY },
    { label: quiz ? `🧩 Quiz #${quiz}` : "🧩 Today's quiz", url: STRATA_QUIZ },
  ];
  const text = [
    "Today's lesson and quick questions are ready on Strata.",
    quiz ? `🧩 Daily quiz #${quiz} is up: ten questions, the same for everyone.` : null,
    ...(almanac?.line ? ["", almanac.line] : []),
  ].filter((l) => l !== null).join("\n");
  const buttons = [links, ...(almanac ? [[{ label: "📖 Almanac", url: ALMANAC_DASHBOARD }]] : [])];
  await sendSafe(ctx, { html: true, title: `📚 Strata · ${dayLabel(ctx.local.date)}`, text, buttons });
}

/**
 * The daily study nudge, linking to Strata. `lessons` (the old pack) is kept only so Got it / Again
 * buttons on past lesson messages still work until the history moves to Strata; it is injectable for tests.
 */
export function makeStudyModule(lessons: readonly Lesson[] = LESSONS): Module {
  const mark = (what: "got" | "again") => async (ctx: Ctx, arg: string) => (await markLesson(ctx, lessons, arg, what)) ?? GONE;
  return {
    id: "study",
    title: "Study",
    enabledByDefault: true,
    settings: [
      { key: "time", label: "Send at", type: "time", default: DEFAULT_TIME, help: "A morning message with links to today's Strata set and daily quiz." },
      { key: "almanac", label: "Include today's Almanac topic", type: "toggle", default: "on", help: "Adds a line and an Almanac button to the morning message." },
    ],
    schedules: [{ id: "send", at: async (ctx) => (await ctx.setting("study", "time")) || DEFAULT_TIME }],
    async runSchedule(ctx, id) {
      if (id === "send") await deliver(ctx);
    },
    commands: [
      { name: "study", description: "Links to today's Strata set and quiz", run: (ctx) => deliver(ctx) },
      { name: "almanac", description: "Today's Almanac subject", run: async (ctx) => void (await sendSafe(ctx, await almanacMessage(ctx))) },
    ],
    actions: { got: mark("got"), again: mark("again") },
  };
}

export const studyModule = makeStudyModule();
