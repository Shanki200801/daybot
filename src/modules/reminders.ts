import type { OutButton } from "tgnotify/core";
import type { Ctx, Module } from "../core/module";
import { addDays, daysBetween } from "../core/time";

const ACTION = "reminders:take:b12";
const TAKEN: OutButton[][] = [[{ label: "Taken ✓", action: ACTION }]];
/** On the digest: tapping must not replace the digest, so it only logs and toasts. */
const DIGEST_TAKEN: OutButton[][] = [[{ label: "B12 taken ✓", action: "reminders:take:digest" }]];
const EARLY: OutButton[][] = [[{ label: "I took it today", action: ACTION }]];
const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

const pretty = (date: string) => {
  const [y, m, d] = date.split("-").map(Number);
  return `${WEEKDAYS[new Date(Date.UTC(y, m - 1, d)).getUTCDay()]} ${d} ${MONTHS[m - 1]}`;
};
const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? "" : "s"}`;

async function every(ctx: Ctx): Promise<number> {
  const n = Number(await ctx.setting("reminders", "b12_every"));
  return Number.isFinite(n) && n >= 1 ? Math.floor(n) : 4;
}

/** Where the B12 cycle stands today. No record yet = today is a B12 day. */
export async function b12Status(ctx: Ctx): Promise<{ due: boolean; last: string | null; sinceLast: number | null; next: string }> {
  const v = await ctx.setting("reminders", "b12_last_taken");
  const last = /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : null;
  if (!last) return { due: true, last: null, sinceLast: null, next: ctx.local.date };
  const sinceLast = daysBetween(last, ctx.local.date);
  const n = await every(ctx);
  return { due: sinceLast >= n, last, sinceLast, next: addDays(last, n) };
}

function dueText(s: { sinceLast: number | null }): string {
  return s.sinceLast === null
    ? "💊 It's a B12 day! Take it and tap Taken ✓ so I can keep count."
    : `💊 It's a B12 day! It's been ${plural(s.sinceLast, "day")} since your last one.`;
}

async function take(ctx: Ctx): Promise<string> {
  await ctx.store.set("reminders", "b12_last_taken", ctx.local.date);
  return addDays(ctx.local.date, await every(ctx));
}

export const remindersModule: Module = {
  id: "reminders",
  title: "Reminders",
  enabledByDefault: true,
  settings: [
    { key: "b12_every", label: "B12 every (days)", type: "number", default: "4" },
    { key: "b12_due", label: "Remind at", type: "time", default: "09:00" },
    { key: "b12_nag", label: "Nag again at", type: "time", default: "20:00" },
    { key: "b12_last_taken", label: "Last taken (YYYY-MM-DD)", type: "text", help: "Updated when you tap Taken ✓. Leave empty and today counts as a B12 day." },
  ],
  schedules: [
    { id: "due", at: async (ctx) => (await ctx.setting("reminders", "b12_due")) || "09:00" },
    { id: "nag", at: async (ctx) => (await ctx.setting("reminders", "b12_nag")) || "20:00" },
  ],
  async runSchedule(ctx, id) {
    const s = await b12Status(ctx);
    if (!s.due) return;
    if (id === "due") {
      // A catch-up after the nag time leaves the reminding to the nag, so only one message goes out.
      const nagAt = (await ctx.setting("reminders", "b12_nag")) || "20:00";
      const dueAt = (await ctx.setting("reminders", "b12_due")) || "09:00";
      if (nagAt > dueAt && ctx.local.time >= nagAt) return;
      await ctx.transport.send({ text: dueText(s), buttons: TAKEN });
    } else if (id === "nag") {
      await ctx.transport.send({ text: "💊 Reminder: it's still a B12 day — you haven't marked it taken yet.", buttons: TAKEN });
    }
  },
  commands: [{
    name: "b12", description: "When's the next B12 day",
    async run(ctx) {
      const s = await b12Status(ctx);
      if (s.due) return void (await ctx.transport.send({ text: dueText(s), buttons: TAKEN }));
      const takenToday = s.last === ctx.local.date;
      const left = daysBetween(ctx.local.date, s.next);
      const text = `💊 Next B12 day: ${pretty(s.next)} (in ${plural(left, "day")}). ${takenToday ? "Taken today ✓" : `Last taken ${pretty(s.last!)}.`}`;
      await ctx.transport.send(takenToday ? { text } : { text, buttons: EARLY });
    },
  }],
  actions: {
    async take(ctx, arg, inc) {
      const next = await take(ctx);
      if (arg === "digest") return `B12 logged ✓ Next B12 day: ${pretty(next)}`;
      if (inc.kind === "action") await ctx.transport.edit(inc.ref, { text: `💊 B12 taken ✓ Next B12 day: ${pretty(next)}.`, buttons: [] });
    },
  },
  async digest(ctx) {
    const s = await b12Status(ctx);
    if (s.due) {
      return { heading: "💊 Reminders", lines: [s.sinceLast === null ? "B12 day today" : `B12 day today — ${plural(s.sinceLast, "day")} since the last one`], buttons: DIGEST_TAKEN };
    }
    return { heading: "💊 Reminders", lines: [`Next B12 day: ${pretty(s.next)} (in ${plural(daysBetween(ctx.local.date, s.next), "day")})`] };
  },
};
