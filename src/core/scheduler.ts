import type { Ctx, Module } from "./module";
import { modules as registered } from "./registry";

/**
 * Runs every schedule that is due now, at most once per slot.
 * every:n → due when minutes-since-midnight % n == 0; slot = "date HH:MM".
 * at      → due once local time >= at (catches up skipped minutes); slot = date.
 * A slot is claimed in schedule_runs before running, so overlapping cron calls never double-run.
 */
export async function runDue(ctx: Ctx, mods: Module[] = registered): Promise<string[]> {
  const ran: string[] = [];
  const [hh, mm] = ctx.local.time.split(":").map(Number);
  const minutes = hh * 60 + mm;

  for (const m of mods) {
    if (!m.schedules?.length || !m.runSchedule) continue;
    if (!(await enabled(ctx, m))) continue;
    for (const s of m.schedules) {
      let slot: string | null = null;
      try {
        if (s.every && s.every > 0) {
          if (minutes % s.every === 0) slot = `${ctx.local.date} ${ctx.local.time}`;
        } else if (s.at) {
          const at = await s.at(ctx);
          if (at && /^\d{2}:\d{2}$/.test(at) && ctx.local.time >= at) slot = ctx.local.date;
        }
        if (!slot) continue;
        const r = await ctx.env.DB.prepare("INSERT OR IGNORE INTO schedule_runs (module, schedule, slot, at) VALUES (?, ?, ?, ?)")
          .bind(m.id, s.id, slot, ctx.now.getTime()).run();
        if (r.meta.changes !== 1) continue;
        const id = `${m.id}:${s.id}:${slot}`;
        ran.push(id);
        await m.runSchedule(ctx, s.id);
      } catch (err) {
        ctx.log(`schedule ${m.id}:${s.id} failed: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
  }
  return ran;
}

/** Like ctx.enabled, but honours the passed module's own default (it may not be registered). */
async function enabled(ctx: Ctx, m: Module): Promise<boolean> {
  const v = await ctx.store.get(m.id, "enabled");
  if (v === "on") return true;
  if (v === "off") return false;
  return m.enabledByDefault;
}
