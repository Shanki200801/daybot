import type { OutButton } from "tgnotify/core";
import type { Ctx, Module } from "../../core/module";
import { sendSafe } from "../../core/send";
import { ALMANAC_DASHBOARD, almanacEnabled, almanacLine, almanacMessage } from "./almanac";
import { STRATA_QUIZ, STRATA_TODAY, fetchQuizNumber } from "./strata";

const DEFAULT_TIME = "08:30";

const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
export function dayLabel(date: string): string {
  const [y, m, d] = date.split("-").map(Number);
  return `${WEEKDAYS[new Date(Date.UTC(y, m - 1, d)).getUTCDay()]} ${d} ${MONTHS[m - 1]}`;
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

/** The daily study nudge: a morning message (and /study) linking to Strata. */
export function makeStudyModule(): Module {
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
  };
}

export const studyModule = makeStudyModule();
