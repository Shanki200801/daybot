import type { OutButton, OutMessage } from "tgnotify/core";
import type { Ctx, Module, Section } from "../core/module";
import { modules as registered } from "../core/registry";
import { sendSafe } from "../core/send";

const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

function title(date: string): string {
  const [y, m, d] = date.split("-").map(Number);
  const wd = new Date(Date.UTC(y, m - 1, d)).getUTCDay();
  return `☀️ ${WEEKDAYS[wd]} ${d} ${MONTHS[m - 1]}`;
}

/** Every enabled module's digest section, in registry order. A failing module shows a warning and nothing else breaks. */
export async function buildDigest(ctx: Ctx, mods?: Module[]): Promise<OutMessage> {
  const list = mods ?? registered;
  const sections: { heading: string; lines: string[] }[] = [];
  const buttons: OutButton[][] = [];
  for (const m of list) {
    if (!m.digest || m.id === "digest" || !(await enabled(ctx, m))) continue;
    let got: Section | Section[] | null;
    try {
      got = await m.digest(ctx);
    } catch (err) {
      ctx.log(`digest ${m.id}: ${err instanceof Error ? err.message : String(err)}`);
      got = { heading: m.title, lines: ["⚠️ couldn't load"] };
    }
    for (const s of got ? (Array.isArray(got) ? got : [got]) : []) {
      sections.push({ heading: s.heading, lines: s.lines });
      if (s.buttons) buttons.push(...s.buttons);
    }
  }
  return { title: title(ctx.local.date), sections, ...(buttons.length ? { buttons } : {}) };
}

async function enabled(ctx: Ctx, m: Module): Promise<boolean> {
  const v = await ctx.store.get(m.id, "enabled");
  return v === "on" ? true : v === "off" ? false : m.enabledByDefault;
}

export const digestModule: Module = {
  id: "digest",
  title: "Morning digest",
  enabledByDefault: true,
  settings: [{ key: "time", label: "Send at", type: "time", default: "05:45" }],
  schedules: [{ id: "send", at: async (ctx) => (await ctx.setting("digest", "time")) || "05:45" }],
  async runSchedule(ctx, id) {
    if (id === "send") await sendSafe(ctx, await buildDigest(ctx));
  },
  commands: [{ name: "digest", description: "Send the morning digest now", async run(ctx) { await sendSafe(ctx, await buildDigest(ctx)); } }],
};
