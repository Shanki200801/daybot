import type { OutButton } from "tgnotify/core";
import type { Ctx, Module } from "../core/module";
import { daysBetween } from "../core/time";

const TAKE: OutButton[][] = [[{ label: "Taken ✓", action: "reminders:take:b12" }]];

async function every(ctx: Ctx): Promise<number> {
  const n = Number(await ctx.setting("reminders", "b12_every"));
  return Number.isFinite(n) && n >= 1 ? Math.floor(n) : 4;
}

/** Last day B12 was taken; the first time it's read, the cycle starts today. */
async function lastTaken(ctx: Ctx): Promise<string> {
  const v = await ctx.setting("reminders", "b12_last_taken");
  if (/^\d{4}-\d{2}-\d{2}$/.test(v)) return v;
  await ctx.store.set("reminders", "b12_last_taken", ctx.local.date);
  return ctx.local.date;
}

export async function b12Due(ctx: Ctx): Promise<boolean> {
  return daysBetween(await lastTaken(ctx), ctx.local.date) >= (await every(ctx));
}

async function take(ctx: Ctx): Promise<void> {
  await ctx.store.set("reminders", "b12_last_taken", ctx.local.date);
}

export const remindersModule: Module = {
  id: "reminders",
  title: "Reminders",
  enabledByDefault: true,
  settings: [
    { key: "b12_every", label: "B12 every (days)", type: "number", default: "4" },
    { key: "b12_due", label: "Remind at", type: "time", default: "09:00" },
    { key: "b12_nag", label: "Nag again at", type: "time", default: "20:00" },
    { key: "b12_last_taken", label: "Last taken (YYYY-MM-DD)", type: "text", help: "Updated when you tap Taken ✓ or send /b12." },
  ],
  schedules: [
    { id: "due", at: async (ctx) => (await ctx.setting("reminders", "b12_due")) || "09:00" },
    { id: "nag", at: async (ctx) => (await ctx.setting("reminders", "b12_nag")) || "20:00" },
  ],
  async runSchedule(ctx, id) {
    if (!(await b12Due(ctx))) return;
    if (id === "due") {
      // A catch-up after the nag time leaves the reminding to the nag, so only one message goes out.
      const nagAt = (await ctx.setting("reminders", "b12_nag")) || "20:00";
      const dueAt = (await ctx.setting("reminders", "b12_due")) || "09:00";
      if (nagAt > dueAt && ctx.local.time >= nagAt) return;
      await ctx.transport.send({ text: "💊 B12 due", buttons: TAKE });
    } else if (id === "nag") {
      await ctx.transport.send({ text: "💊 Still due: B12", buttons: TAKE });
    }
  },
  commands: [{
    name: "b12", description: "Log that you took B12",
    async run(ctx) { await take(ctx); await ctx.transport.send({ text: "Logged B12 ✓" }); },
  }],
  actions: {
    async take(ctx, _arg, inc) {
      await take(ctx);
      if (inc.kind === "action") await ctx.transport.edit(inc.ref, { text: "💊 B12 taken ✓", buttons: [] });
    },
  },
  async digest(ctx) {
    if (!(await b12Due(ctx))) return null;
    return { heading: "💊 Reminders", lines: ["B12 due today"], buttons: TAKE };
  },
};

