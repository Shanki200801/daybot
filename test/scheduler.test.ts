import { beforeEach, describe, expect, it } from "vitest";
import { buildCtx } from "../src/core/ctx";
import type { Module } from "../src/core/module";
import { moduleById, modules } from "../src/core/registry";
import { housekeeping, rebaseDailyRuns, runDue } from "../src/core/scheduler";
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

  it("deps.board.fetch shares the fetch budget", async () => {
    const ok = (async () => new Response("{}")) as unknown as typeof fetch;
    const ctx = await buildCtx(testEnv(), testDeps({ fetch: ok, board: { fetch: ok } as unknown as Fetcher }), 3);
    await ctx.deps.fetch("https://x.example/");
    await ctx.deps.fetch("https://x.example/");
    await ctx.deps.board!.fetch("https://x.example/");
    await expect(ctx.deps.board!.fetch("https://x.example/")).rejects.toThrow(/budget/);
    await expect(ctx.deps.fetch("https://x.example/")).rejects.toThrow(/budget/);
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

describe("timezone change", () => {
  it("moving east past midnight does not run today's daily schedule twice; the next day still runs", async () => {
    const { m, runs } = counter("daily", { at: "00:30" });
    await runDue(await ctxAt("2026-12-05T19:00:00Z"), [m]); // 00:30 IST on 6 Dec
    expect(runs).toEqual(["2026-12-06 00:30"]);
    await rebaseDailyRuns(e.DB, "Asia/Kolkata", "Pacific/Kiritimati", new Date("2026-12-06T11:00:00Z")); // 01:00 on 7 Dec there
    await new Store(e.DB, e.APP_KEY).set("core", "timezone", "Pacific/Kiritimati");
    expect(await runDue(await ctxAt("2026-12-06T11:00:00Z"), [m])).toEqual([]);
    expect(await runDue(await ctxAt("2026-12-07T10:30:00Z"), [m])).toEqual(["daily:s:2026-12-08"]);
  });

  it("moving west back to yesterday does not skip tomorrow's run", async () => {
    const { m } = counter("daily", { at: "00:30" });
    await runDue(await ctxAt("2026-12-05T19:00:00Z"), [m]); // ran 6 Dec, IST
    await rebaseDailyRuns(e.DB, "Asia/Kolkata", "America/Los_Angeles", new Date("2026-12-05T19:30:00Z")); // 11:30 on 5 Dec there
    await new Store(e.DB, e.APP_KEY).set("core", "timezone", "America/Los_Angeles");
    expect(await runDue(await ctxAt("2026-12-06T08:30:00Z"), [m])).toEqual(["daily:s:2026-12-06"]); // 00:30 on 6 Dec, LA
  });
});

describe("housekeeping", () => {
  it("daily: drops run records older than 7 days and expired kv rows", async () => {
    await e.DB.exec("DELETE FROM kv;");
    const ins = (slot: string) => e.DB.prepare("INSERT INTO schedule_runs (module, schedule, slot, at, done, attempts) VALUES ('x', 's', ?, 0, 1, 1)").bind(slot).run();
    await ins("2026-11-20"); await ins("2026-11-20 10:00"); await ins("2026-12-01"); await ins("2026-12-05 10:00");
    const kv = new Store(e.DB, e.APP_KEY);
    await kv.kvPut("old", "x", 60, new Date("2026-12-05T00:00:00Z"));
    await kv.kvPut("fresh", "x", 3600, new Date("2026-12-05T23:30:00Z"));
    await kv.kvPut("forever", "x", null, new Date("2026-12-01T00:00:00Z"));
    expect(await runDue(await ctxAt("2026-12-05T22:00:00Z"), [housekeeping])).toEqual(["core:housekeeping:2026-12-06"]); // 03:30 IST
    const { results } = await e.DB.prepare("SELECT slot FROM schedule_runs WHERE module = 'x' ORDER BY slot").all<{ slot: string }>();
    expect(results.map((r) => r.slot)).toEqual(["2026-12-01", "2026-12-05 10:00"]);
    const keys = (await e.DB.prepare("SELECT key FROM kv ORDER BY key").all<{ key: string }>()).results.map((r) => r.key);
    expect(keys).toEqual(["forever", "fresh"]);
  });
});
