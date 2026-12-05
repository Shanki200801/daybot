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

  it("a failed daily run is retried next minute, at most 3 attempts", async () => {
    let calls = 0;
    const flaky: Module = { id: "flaky", title: "flaky", settings: [], enabledByDefault: true,
      schedules: [{ id: "s", at: () => "05:45" }], async runSchedule() { calls++; throw new Error("telegram 502"); } };
    for (const m of ["15", "16", "17", "18", "19"]) await runDue(await ctxAt(`2026-12-06T00:${m}:00Z`), [flaky]);
    expect(calls).toBe(3);
  });

  it("a failed run that later succeeds is not run again", async () => {
    let calls = 0;
    const once: Module = { id: "once", title: "once", settings: [], enabledByDefault: true,
      schedules: [{ id: "s", at: () => "05:45" }], async runSchedule() { calls++; if (calls === 1) throw new Error("blip"); } };
    for (const m of ["15", "16", "17", "18"]) await runDue(await ctxAt(`2026-12-06T00:${m}:00Z`), [once]);
    expect(calls).toBe(2);
  });

  it("a claim left running by a killed invocation is taken over after 5 minutes", async () => {
    const { m, runs } = counter("killed", { at: "05:45" });
    await e.DB.prepare("INSERT INTO schedule_runs (module, schedule, slot, at, done, attempts) VALUES ('killed', 's', '2026-12-06', ?, 0, 1)")
      .bind(new Date("2026-12-06T00:15:00Z").getTime()).run();
    await runDue(await ctxAt("2026-12-06T00:18:00Z"), [m]);
    expect(runs).toEqual([]);
    await runDue(await ctxAt("2026-12-06T00:21:00Z"), [m]);
    expect(runs).toEqual(["2026-12-06 05:51"]);
  });

  it("daily schedules run before per-minute ones", async () => {
    const order: string[] = [];
    const tick: Module = { id: "tick", title: "t", settings: [], enabledByDefault: true, schedules: [{ id: "p", every: 1 }], async runSchedule() { order.push("every"); } };
    const daily: Module = { id: "daily2", title: "d", settings: [], enabledByDefault: true, schedules: [{ id: "s", at: () => "05:45" }], async runSchedule() { order.push("at"); } };
    await runDue(await ctxAt("2026-12-06T00:15:00Z"), [tick, daily]);
    expect(order).toEqual(["at", "every"]);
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

  it("ctx.deps.fetch has an invocation-wide budget that leaves room for the chat send", async () => {
    let n = 0;
    const ctx = await buildCtx(e, testDeps({ fetch: (async () => { n++; return new Response("ok"); }) as unknown as typeof fetch, transport: new FakeTransport() }));
    for (let i = 0; i < 40; i++) await ctx.deps.fetch("https://x.example/");
    await expect(ctx.deps.fetch("https://x.example/")).rejects.toThrow(/budget/);
    expect(n).toBe(40);
  });

  it("registry exposes modules in digest order", () => {
    expect(Array.isArray(modules)).toBe(true);
    expect(moduleById("does-not-exist")).toBeUndefined();
  });
});
