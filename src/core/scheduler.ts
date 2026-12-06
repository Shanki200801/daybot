import { syncCommands } from "../chat/telegram";
import type { Ctx, Module, Schedule } from "./module";
import { modules as registered } from "./registry";
import { addDays, localParts } from "./time";

const KEEP_DAYS = 7;

/** Built-in daily cleanup: old run records (the per-minute ping adds ~1,440 a day) and expired kv rows. */
export const housekeeping: Module = {
  id: "core",
  title: "Housekeeping",
  settings: [],
  enabledByDefault: true,
  schedules: [{ id: "housekeeping", at: () => "03:30" }],
  async runSchedule(ctx) {
    await ctx.env.DB.prepare("DELETE FROM schedule_runs WHERE slot < ?").bind(addDays(ctx.local.date, -KEEP_DAYS)).run();
    await ctx.env.DB.prepare("DELETE FROM kv WHERE expires_at IS NOT NULL AND expires_at <= ?").bind(ctx.now.getTime()).run();
    await syncCommands(ctx);
  },
};

/**
 * Daily runs are keyed by the local date. When the timezone changes, carry today's records to the
 * new local date (moving east past midnight would otherwise run the morning jobs again), or drop
 * them when the new date is earlier (they would otherwise block tomorrow's runs).
 */
export async function rebaseDailyRuns(db: D1Database, oldTz: string, newTz: string, now: Date): Promise<void> {
  const from = localParts(now, oldTz).date;
  const to = localParts(now, newTz).date;
  if (from === to) return;
  if (to > from) {
    await db.prepare(`INSERT OR IGNORE INTO schedule_runs (module, schedule, slot, at, done, attempts)
      SELECT module, schedule, ?, at, done, attempts FROM schedule_runs WHERE slot = ?`).bind(to, from).run();
  } else {
    await db.prepare("DELETE FROM schedule_runs WHERE slot = ?").bind(from).run();
  }
}

const LEASE_MS = 5 * 60_000;
const MAX_ATTEMPTS = 3;

/**
 * Runs every schedule that is due now.
 * at      → due once local time >= at (catches up skipped minutes); slot = date. Runs once per day:
 *           the claim is a lease, so a run that throws (or whose invocation is killed) is retried
 *           on a later minute, up to 3 attempts; a finished run never runs again.
 * every:n → due when minutes-since-midnight % n == 0; slot = "date HH:MM"; best effort, no retry.
 * Daily schedules run first so a slow per-minute job can't starve them.
 */
export async function runDue(ctx: Ctx, mods: Module[] = [...registered, housekeeping]): Promise<string[]> {
  const ran: string[] = [];
  const [hh, mm] = ctx.local.time.split(":").map(Number);
  const minutes = hh * 60 + mm;
  const now = ctx.now.getTime();

  const active: Module[] = [];
  for (const m of mods) if (m.schedules?.length && m.runSchedule && (await enabled(ctx, m))) active.push(m);

  // Today's daily claims in one read.
  const { results } = await ctx.env.DB.prepare("SELECT module, schedule, done, attempts, at FROM schedule_runs WHERE slot = ?")
    .bind(ctx.local.date).all<{ module: string; schedule: string; done: number; attempts: number; at: number }>();
  const claims = new Map(results.map((r) => [`${r.module}:${r.schedule}`, r]));

  const run = async (m: Module, s: Schedule, slot: string, daily: boolean) => {
    const id = `${m.id}:${s.id}:${slot}`;
    ran.push(id);
    try {
      await m.runSchedule!(ctx, s.id);
      if (daily) await ctx.env.DB.prepare("UPDATE schedule_runs SET done = 1 WHERE module = ? AND schedule = ? AND slot = ?").bind(m.id, s.id, slot).run();
    } catch (err) {
      ctx.log(`schedule ${m.id}:${s.id} failed: ${err instanceof Error ? err.message : String(err)}`);
      // Expire the lease at once so the next minute may retry.
      if (daily) await ctx.env.DB.prepare("UPDATE schedule_runs SET at = 0 WHERE module = ? AND schedule = ? AND slot = ?").bind(m.id, s.id, slot).run();
    }
  };

  for (const m of active) {
    for (const s of m.schedules!) {
      if (!s.at || (s.every && s.every > 0)) continue;
      try {
        const at = await s.at(ctx);
        if (!at || !/^\d{2}:\d{2}$/.test(at) || ctx.local.time < at) continue;
        const slot = ctx.local.date;
        const c = claims.get(`${m.id}:${s.id}`);
        let claimed = false;
        if (!c) {
          const r = await ctx.env.DB.prepare("INSERT OR IGNORE INTO schedule_runs (module, schedule, slot, at, done, attempts) VALUES (?, ?, ?, ?, 0, 1)")
            .bind(m.id, s.id, slot, now).run();
          claimed = r.meta.changes === 1;
        } else if (!c.done && c.attempts < MAX_ATTEMPTS && c.at <= now - LEASE_MS) {
          const r = await ctx.env.DB.prepare("UPDATE schedule_runs SET at = ?, attempts = attempts + 1 WHERE module = ? AND schedule = ? AND slot = ? AND done = 0 AND at = ?")
            .bind(now, m.id, s.id, slot, c.at).run();
          claimed = r.meta.changes === 1;
        }
        if (claimed) await run(m, s, slot, true);
      } catch (err) {
        ctx.log(`schedule ${m.id}:${s.id} failed: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
  }

  for (const m of active) {
    for (const s of m.schedules!) {
      if (!(s.every && s.every > 0) || minutes % s.every !== 0) continue;
      try {
        const slot = `${ctx.local.date} ${ctx.local.time}`;
        const r = await ctx.env.DB.prepare("INSERT OR IGNORE INTO schedule_runs (module, schedule, slot, at, done, attempts) VALUES (?, ?, ?, ?, 1, 1)")
          .bind(m.id, s.id, slot, now).run();
        if (r.meta.changes === 1) await run(m, s, slot, false);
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
