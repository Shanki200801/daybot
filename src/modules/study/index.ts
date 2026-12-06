import type { OutButton, OutMessage } from "tgnotify/core";
import { ACTION_PREFIX } from "tgnotify/telegram";
import type { Ctx, Module } from "../../core/module";
import { safeUrl, sendSafe } from "../../core/send";
import { addDays, localParts } from "../../core/time";
import { esc } from "../../web/html";
import { ALMANAC_DASHBOARD, almanacEnabled, almanacLine, almanacMessage } from "./almanac";
import { AGAIN_DAYS, TRACK_LABEL, clearReviews, dueReviews, loadProgress, markSent, pickLesson, setStatus } from "./data";
import { LESSONS } from "./lessons.gen";
import type { Lesson } from "./types";

const DEFAULT_TIME = "08:30";
const MAX_CALLBACK_BYTES = 64;
/** Holds the pack size when the "all sent" message went out, so it is said once per pack. */
const ALL_SENT_KEY = "study:all-sent";
const GONE = "That lesson isn't in the pack any more";

const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
export function dayLabel(date: string): string {
  const [y, m, d] = date.split("-").map(Number);
  return `${WEEKDAYS[new Date(Date.UTC(y, m - 1, d)).getUTCDay()]} ${d} ${MONTHS[m - 1]}`;
}

/**
 * The address the owner's pages are served from: the origin saved at first sign-in (core.public_url,
 * the same one the Telegram webhook uses), else the optional PUBLIC_URL var. Null if neither is set.
 */
export async function publicOrigin(ctx: Ctx): Promise<string | null> {
  for (const v of [await ctx.store.get("core", "public_url"), ctx.env.PUBLIC_URL]) {
    const u = safeUrl(v ?? undefined);
    if (u) return new URL(u).origin;
  }
  return null;
}

export const lessonPath = (id: string) => `/study/${encodeURIComponent(id)}`;

/** Got it / Again, from a chat button or the lesson page. Returns the confirmation, or null for an unknown lesson. */
export async function markLesson(ctx: Ctx, lessons: readonly Lesson[], id: string, what: "got" | "again"): Promise<string | null> {
  if (!lessons.some((l) => l.id === id)) return null;
  const due = what === "again" ? addDays(ctx.local.date, AGAIN_DAYS) : null;
  await setStatus(ctx.env.DB, id, what, due, ctx.now, ctx.local.date);
  return due ? `🔁 Again on ${dayLabel(due)}` : "✅ Got it";
}

/** Telegram's callback_data limit applies to what tgnotify sends: its prefix plus the action. */
const fits = (action: string) => new TextEncoder().encode(ACTION_PREFIX + action).length <= MAX_CALLBACK_BYTES;

/** Messages are sent as HTML: every lesson value is escaped here. */
function lessonMessage(ctx: Ctx, l: Lesson, reviews: string[], origin: string | null, almanac: { line: string | null } | null): OutMessage {
  const links: OutButton[] = origin ? [{ label: "📖 Read", url: `${origin}${lessonPath(l.id)}` }] : [];
  if (almanac) links.push({ label: "📖 Almanac", url: ALMANAC_DASHBOARD });
  const row: OutButton[] = [];
  for (const [label, name] of [["✅ Got it", "got"], ["🔁 Again", "again"]] as const) {
    const action = `study:${name}:${l.id}`;
    if (fits(action)) row.push({ label, action });
    else ctx.log(`study: dropped button over 64 bytes: ${l.id}`);
  }
  const text = [esc(l.summary), "", `❓ ${esc(l.question)}`, ...(almanac?.line ? ["", almanac.line] : []), ...(reviews.length ? ["", ...reviews] : [])].join("\n");
  const buttons = [links, row].filter((r) => r.length);
  return { html: true, title: `📚 ${TRACK_LABEL[l.track]}: ${esc(l.title)}`, text, ...(buttons.length ? { buttons } : {}) };
}

const reviewLine = (l: Lesson, origin: string | null) =>
  origin ? `🔁 Review: <a href="${esc(`${origin}${lessonPath(l.id)}`)}">${esc(l.title)}</a>` : `🔁 Review: ${esc(l.title)}`;

const allSent = (reviews: string[]): OutMessage => ({
  html: true, title: "📚 Study",
  text: ["🎉 You've had every lesson in the pack.", ...(reviews.length ? ["", ...reviews] : ["Nothing is due for review."])].join("\n"),
});

/**
 * morning: weekends get a read lesson; "all sent" is said once, after that only reviews are sent.
 * now (/study): alternates dsa and design on any day, then read; always answers.
 */
async function deliver(ctx: Ctx, lessons: readonly Lesson[], mode: "morning" | "now"): Promise<void> {
  if (!lessons.length) {
    if (mode === "now") await sendSafe(ctx, { text: "No lessons yet." });
    return;
  }
  const done = await loadProgress(ctx.env.DB);
  const weekday = localParts(ctx.now, ctx.tz).weekday;
  const lesson = pickLesson(lessons, done, mode === "morning" && (weekday === 0 || weekday === 6));
  const origin = await publicOrigin(ctx);
  const due = dueReviews(lessons, done, ctx.local.date);
  const reviews = due.map((l) => reviewLine(l, origin));
  const shown = () => clearReviews(ctx.env.DB, due.map((l) => l.id));

  if (lesson) {
    // Send first: if sending fails the lesson stays unsent and the scheduler's retry picks it again.
    const almanac = (await almanacEnabled(ctx)) ? { line: await almanacLine(ctx) } : null;
    await sendSafe(ctx, lessonMessage(ctx, lesson, reviews, origin, almanac));
    await markSent(ctx.env.DB, lesson.id, ctx.now, ctx.local.date);
    await shown();
    return;
  }
  if (mode === "now") {
    await sendSafe(ctx, allSent(reviews));
    return void (await shown());
  }

  const size = String(lessons.length);
  if ((await ctx.store.kvGet(ALL_SENT_KEY, ctx.now)) !== size) {
    await sendSafe(ctx, allSent(reviews));
    await ctx.store.kvPut(ALL_SENT_KEY, size, null, ctx.now);
    await shown();
  } else if (reviews.length) {
    await sendSafe(ctx, { html: true, title: "📚 Study", text: reviews.join("\n") });
    await shown();
  }
}

/** A daily interview-prep lesson. `lessons` is injectable for tests; the app uses the generated pack. */
export function makeStudyModule(lessons: readonly Lesson[] = LESSONS): Module {
  const mark = (what: "got" | "again") => async (ctx: Ctx, arg: string) => (await markLesson(ctx, lessons, arg, what)) ?? GONE;
  return {
    id: "study",
    title: "Study",
    enabledByDefault: true,
    settings: [
      { key: "time", label: "Send at", type: "time", default: DEFAULT_TIME, help: "One lesson a day: DSA and system design on weekdays, a long read at weekends." },
      { key: "almanac", label: "Include today's Almanac topic", type: "toggle", default: "on", help: "Adds a line and an Almanac button to the lesson message." },
    ],
    schedules: [{ id: "send", at: async (ctx) => (await ctx.setting("study", "time")) || DEFAULT_TIME }],
    async runSchedule(ctx, id) {
      if (id === "send") await deliver(ctx, lessons, "morning");
    },
    commands: [
      { name: "study", description: "Send the next study lesson now", run: (ctx) => deliver(ctx, lessons, "now") },
      { name: "almanac", description: "Today's Almanac subject", run: async (ctx) => void (await sendSafe(ctx, await almanacMessage(ctx))) },
    ],
    actions: { got: mark("got"), again: mark("again") },
  };
}

export const studyModule = makeStudyModule();
