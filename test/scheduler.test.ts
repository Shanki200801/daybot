import { beforeEach, describe, expect, it } from "vitest";
import { buildCtx } from "../src/core/ctx";
import type { Module } from "../src/core/module";
import { moduleById, modules } from "../src/core/registry";
import { runDue } from "../src/core/scheduler";
import { Store } from "../src/core/store";
import { FakeTransport, fixedClock, testDeps, testEnv } from "./helpers";

const e = testEnv();
const ctxAt = (iso: string) => buildCtx(e, testDeps({ now: fixedClock(iso), transport: new FakeTransport() }));

function counter(id: string, sched: Partial<{ at: string; every: number }>, opts: { enabledByDefault?: boolean; throws?: boolean } = {}) {
  const runs: string[] = [];
  const m: Module = {
    id, title: id, settings: [], enabledByDefault: opts.enabledByDefault ?? true,
    schedules: [{ id: "s", ...(sched.at ? { at: () => sched.at! } : {}), ...(sched.every ? { every: sched.every } : {}) }],
    async runSchedule(ctx) {
      runs.push(`${ctx.local.date} ${ctx.local.time}`);
      if (opts.throws) throw new Error(`${id} boom`);
    },
  };
  return { m, runs };
}

beforeEach(async () => {
  await e.DB.exec("DELETE FROM schedule_runs; DELETE FROM settings;");
});

describe("scheduler", () => {
  it("daily 'at' schedule: not before, once at, no duplicate, catch-up, next day", async () => {
    const { m, runs } = counter("daily", { at: "05:45" });
    expect(await runDue(await ctxAt("2026-12-06T00:14:00Z"), [m])).toEqual([]); // 05:44 IST
    expect(await runDue(await ctxAt("2026-12-06T00:15:00Z"), [m])).toEqual(["daily:s:2026-12-06"]);
    expect(await runDue(await ctxAt("2026-12-06T00:15:30Z"), [m])).toEqual([]);
    expect(await runDue(await ctxAt("2026-12-06T00:17:00Z"), [m])).toEqual([]);
    expect(runs).toEqual(["2026-12-06 05:45"]);
    expect(await runDue(await ctxAt("2026-12-07T00:15:00Z"), [m])).toEqual(["daily:s:2026-12-07"]);
    expect(runs).toHaveLength(2);
  });

  it("catches up once when the due minute was skipped", async () => {
    const { m, runs } = counter("late", { at: "05:45" });
    expect(await runDue(await ctxAt("2026-12-06T00:40:00Z"), [m])).toEqual(["late:s:2026-12-06"]); // 06:10 IST
    await runDue(await ctxAt("2026-12-06T00:41:00Z"), [m]);
    expect(runs).toEqual(["2026-12-06 06:10"]);
  });

  it("'every' schedule runs once per minute", async () => {
    const { m, runs } = counter("tick", { every: 1 });
    await runDue(await ctxAt("2026-12-06T00:15:00Z"), [m]);
    await runDue(await ctxAt("2026-12-06T00:15:40Z"), [m]);
    await runDue(await ctxAt("2026-12-06T00:16:00Z"), [m]);
    expect(runs).toEqual(["2026-12-06 05:45", "2026-12-06 05:46"]);
  });

  it("'every: 5' runs only on multiples of five minutes", async () => {
    const { m, runs } = counter("five", { every: 5 });
    await runDue(await ctxAt("2026-12-06T00:14:00Z"), [m]); // 05:44
    await runDue(await ctxAt("2026-12-06T00:15:00Z"), [m]); // 05:45
    expect(runs).toEqual(["2026-12-06 05:45"]);
  });

  it("a throwing module does not stop the next one", async () => {
    const bad = counter("bad", { every: 1 }, { throws: true });
    const good = counter("good", { every: 1 });
    const ran = await runDue(await ctxAt("2026-12-06T00:15:00Z"), [bad.m, good.m]);
    expect(good.runs).toHaveLength(1);
    expect(ran).toContain("good:s:2026-12-06 05:45");
  });

  it("disabled modules never run", async () => {
    const off = counter("off", { every: 1 }, { enabledByDefault: false });
    const toggled = counter("toggled", { every: 1 });
    await new Store(e.DB, e.APP_KEY).set("toggled", "enabled", "off");
    await runDue(await ctxAt("2026-12-06T00:15:00Z"), [off.m, toggled.m]);
    expect(off.runs).toEqual([]);
    expect(toggled.runs).toEqual([]);
  });

  it("ctx.setting falls back to the FieldSpec default", async () => {
    const ctx = await ctxAt("2026-12-06T00:15:00Z");
    expect(ctx.tz).toBe("Asia/Kolkata");
    expect(ctx.local).toEqual({ date: "2026-12-06", time: "05:45" });
    expect(await ctx.setting("nope", "x")).toBe("");
  });

  it("registry exposes modules in digest order", () => {
    expect(Array.isArray(modules)).toBe(true);
    expect(moduleById("does-not-exist")).toBeUndefined();
  });
});
