import type { Incoming } from "tgnotify/core";
import { beforeEach, describe, expect, it } from "vitest";
import { buildCtx } from "../src/core/ctx";
import { runDue } from "../src/core/scheduler";
import { Store } from "../src/core/store";
import { loadProgress, pickLesson } from "../src/modules/study/data";
import { makeStudyModule } from "../src/modules/study/index";
import type { Lesson } from "../src/modules/study/types";
import { FakeTransport, fakeFetch, fixedClock, json, testDeps, testEnv } from "./helpers";
import { fixtureLessons } from "./study-fixtures";

const e = testEnv();
const store = () => new Store(e.DB, e.APP_KEY);
let t: FakeTransport;

// 2026-12-07 is a Monday. 08:30 in Asia/Kolkata (the default timezone) is 03:00Z.
const MON_0830 = "2026-12-07T03:00:00Z";
const day = (n: number) => new Date(Date.parse(MON_0830) + n * 86400e3).toISOString();

const STRATA = "https://strata-learn.vercel.app";
const STRATA_API = `${STRATA}/api/public/today-quiz`;
const ALMANAC_API = "https://almanac-learn.vercel.app/api/public/daily-subject";
const ALMANAC_DASHBOARD = "https://almanac-learn.vercel.app/dashboard";
const POINTER = "Today's lesson and quick questions are ready on Strata.";
const SUBJECT = { title: "Raft <consensus> & logs", category: "Distributed systems", difficulty: "hard", estimatedMinutes: 25, description: "d", sources: [] };
const ALMANAC_LINE = "📖 Almanac today: Raft &lt;consensus&gt; &amp; logs · Distributed systems · 25 min";

type Route = (req: Request) => Response | Promise<Response>;

/** Answers both remote services the morning message consults; override either route. */
function fakeNet(over: { quiz?: Route; almanac?: Route } = {}) {
  return fakeFetch({
    [`GET ${STRATA_API}`]: over.quiz ?? (() => json({ number: 42 })),
    [`GET ${ALMANAC_API}`]: over.almanac ?? (() => json({ date: "2026-12-07", subject: SUBJECT })),
  });
}

const FX = fixtureLessons();
const byId = (id: string) => FX.find((l) => l.id === id)!;
const clone = (l: Lesson, id: string, num: number): Lesson => ({ ...l, id, num, title: `${l.title} ${num}` });
/** dsa-01..02, sd-01..02, read-01. */
const MORE: Lesson[] = [byId("dsa-01"), clone(byId("dsa-01"), "dsa-02", 2), byId("sd-01"), clone(byId("sd-01"), "sd-02", 2), byId("read-01")];

const ctxAt = (iso: string, fetch?: typeof globalThis.fetch) => buildCtx(e, testDeps({ now: fixedClock(iso), transport: t, ...(fetch ? { fetch } : {}) }));
const action = (a: string): Incoming => ({ kind: "action", action: a, chat: "1", ref: { transport: "fake", chat: "1", ids: [1] } } as unknown as Incoming);
const row = (id: string) => e.DB.prepare("SELECT * FROM study WHERE id = ?").bind(id).first<{ status: string; due: string | null; sent_date: string }>();
const sentIds = async () => (await e.DB.prepare("SELECT id FROM study ORDER BY sent_at, rowid").all<{ id: string }>()).results.map((r) => r.id);

interface Opts { lessons?: readonly Lesson[]; fetch?: typeof globalThis.fetch }

async function send(iso: string, opts: Opts = {}) {
  await makeStudyModule(opts.lessons ?? FX).runSchedule!(await ctxAt(iso, opts.fetch ?? fakeNet()), "send");
}
async function now(iso: string, opts: Opts = {}) {
  const cmd = makeStudyModule(opts.lessons ?? FX).commands!.find((c) => c.name === "study")!;
  await cmd.run(await ctxAt(iso, opts.fetch ?? fakeNet()), "");
}
async function tap(a: string, iso = MON_0830, lessons: readonly Lesson[] = FX) {
  const [, name, arg] = a.split(":");
  return makeStudyModule(lessons).actions![name!]!(await ctxAt(iso), arg!, action(a));
}

beforeEach(async () => {
  await e.DB.exec("DELETE FROM settings; DELETE FROM schedule_runs; DELETE FROM kv; DELETE FROM study;");
  t = new FakeTransport();
});

describe("study: track picking", () => {
  const pick = async (weekend: boolean, lessons: readonly Lesson[] = MORE) => pickLesson(lessons, await loadProgress(e.DB), weekend)?.id ?? null;
  const mark = (id: string, at: number) => e.DB.prepare("INSERT INTO study (id, sent_at, sent_date, status) VALUES (?, ?, '2026-12-01', 'sent')").bind(id, at).run();

  it("weekday: dsa first, then whichever of dsa/design was sent less recently", async () => {
    expect(await pick(false)).toBe("dsa-01");
    await mark("dsa-01", 1);
    expect(await pick(false)).toBe("sd-01");
    await mark("sd-01", 2);
    expect(await pick(false)).toBe("dsa-02");
    await mark("dsa-02", 3);
    expect(await pick(false)).toBe("sd-02");
  });

  it("a read lesson sent at the weekend doesn't change the dsa/design alternation", async () => {
    await mark("dsa-01", 1);
    await mark("read-01", 2);
    expect(await pick(false)).toBe("sd-01");
  });

  it("weekend: the next read lesson; falls back to dsa/design when reads run out", async () => {
    expect(await pick(true)).toBe("read-01");
    await mark("read-01", 1);
    expect(await pick(true)).toBe("dsa-01");
  });

  it("weekday: falls back to the other track, then to read; null when all sent", async () => {
    await mark("dsa-01", 1);
    await mark("dsa-02", 2);
    expect(await pick(false)).toBe("sd-01");
    await mark("sd-01", 3);
    await mark("sd-02", 4);
    expect(await pick(false)).toBe("read-01");
    await mark("read-01", 5);
    expect(await pick(false)).toBeNull();
  });

  it("lessons are taken in number order within a track", async () => {
    expect(await pick(false, [clone(byId("dsa-01"), "dsa-03", 3), byId("dsa-01")])).toBe("dsa-01");
  });
});

describe("study: morning message", () => {
  it("runs once at 08:30 by default (in the owner's timezone)", async () => {
    await runDue(await ctxAt("2026-12-07T02:59:00Z", fakeNet()), [makeStudyModule(FX)]);
    expect(t.sent).toHaveLength(0);
    await runDue(await ctxAt(MON_0830, fakeNet()), [makeStudyModule(FX)]);
    await runDue(await ctxAt("2026-12-07T03:05:00Z", fakeNet()), [makeStudyModule(FX)]);
    expect(t.sent).toHaveLength(1);
  });

  it("respects study.time", async () => {
    await store().set("study", "time", "09:00");
    await runDue(await ctxAt(MON_0830, fakeNet()), [makeStudyModule(FX)]);
    expect(t.sent).toHaveLength(0);
    await runDue(await ctxAt("2026-12-07T03:30:00Z", fakeNet()), [makeStudyModule(FX)]);
    expect(t.sent).toHaveLength(1);
  });

  it("the message: Strata title, pointer, quiz number, Almanac line and buttons", async () => {
    const f = fakeNet({ quiz: () => json({ number: 42 }) });
    await send(MON_0830, { fetch: f });
    expect(t.sent).toHaveLength(1);
    const m = t.sent[0]!;
    expect(m.html).toBe(true);
    expect(m.title).toBe("📚 Strata · Mon 7 Dec");
    expect(m.text).toBe(`${POINTER}\n🧩 Daily quiz #42 is up: ten questions, the same for everyone.\n\n${ALMANAC_LINE}`);
    expect(m.buttons).toEqual([
      [{ label: "📖 Open today", url: `${STRATA}/today` }, { label: "🧩 Quiz #42", url: `${STRATA}/quiz` }],
      [{ label: "📖 Almanac", url: ALMANAC_DASHBOARD }],
    ]);
    expect(await sentIds()).toEqual([]);
  });

  it("falls back to Today's quiz and leaves the quiz line out on 404, a bad shape or a thrown fetch", async () => {
    const cases: Record<string, Route> = {
      "404": () => json({ error: "none" }, 404),
      "number as string": () => json({ number: "2" }),
      "zero": () => json({ number: 0 }),
      throws: () => { throw new DOMException("timed out", "TimeoutError"); },
    };
    for (const [name, quiz] of Object.entries(cases)) {
      t = new FakeTransport();
      await send(MON_0830, { fetch: fakeNet({ quiz }) });
      expect(t.sent, name).toHaveLength(1);
      const m = t.sent[0]!;
      expect(m.title, name).toBe("📚 Strata · Mon 7 Dec");
      expect(m.text, name).toContain(POINTER);
      expect(m.text, name).not.toContain("Daily quiz");
      expect(m.buttons![0]![1], name).toEqual({ label: "🧩 Today's quiz", url: `${STRATA}/quiz` });
    }
  });

  it("asks Strata for the owner's local date while Almanac still asks the UTC date", async () => {
    const f = fakeNet();
    await send("2026-12-07T19:00:00Z", { fetch: f }); // 00:30 IST on the 8th, still the 7th in UTC
    const dates = (base: string) => f.calls.filter((r) => r.url.startsWith(base)).map((r) => new URL(r.url).searchParams.get("date"));
    expect(dates(STRATA_API)).toEqual(["2026-12-08"]);
    expect(dates(ALMANAC_API)).toEqual(["2026-12-07"]);
    expect(t.sent[0]!.title).toBe("📚 Strata · Tue 8 Dec");
  });

  it("passes a timeout signal to Strata", async () => {
    let signal: AbortSignal | null | undefined;
    const f = ((u: string | URL | Request, init?: RequestInit) => {
      const url = String(u);
      if (url.startsWith(STRATA_API)) signal = init?.signal;
      return Promise.resolve(url.startsWith(STRATA_API) ? json({ number: 3 }) : json({ subject: SUBJECT }));
    }) as unknown as typeof fetch;
    await send(MON_0830, { fetch: f });
    expect(signal).toBeInstanceOf(AbortSignal);
  });

  it("the setting turns the Almanac line, button and fetch off", async () => {
    await store().set("study", "almanac", "off");
    const f = fakeNet();
    await send(MON_0830, { fetch: f });
    expect(f.calls.map((r) => r.url.split("?")[0])).toEqual([STRATA_API]);
    expect(t.sent[0]!.text).toBe(`${POINTER}\n🧩 Daily quiz #42 is up: ten questions, the same for everyone.`);
    expect(t.sent[0]!.buttons).toEqual([
      [{ label: "📖 Open today", url: `${STRATA}/today` }, { label: "🧩 Quiz #42", url: `${STRATA}/quiz` }],
    ]);
  });

  it("/study sends the same message on demand and doesn't stop the morning send", async () => {
    const f = fakeNet({ quiz: () => json({ number: 7 }) });
    await now("2026-12-07T01:00:00Z", { fetch: f });
    expect(t.sent).toHaveLength(1);
    await runDue(await ctxAt(MON_0830, f), [makeStudyModule(FX)]);
    expect(t.sent).toHaveLength(2);
    expect(t.sent[1]!.title).toBe(t.sent[0]!.title);
    expect(t.sent[1]!.text).toBe(t.sent[0]!.text);
    expect(t.sent[1]!.buttons).toEqual(t.sent[0]!.buttons);
    expect(await sentIds()).toEqual([]);
  });
});

describe("study: Got it / Again", () => {
  it("Got it marks the lesson", async () => {
    await send(MON_0830);
    expect(await tap("study:got:dsa-01")).toBe("✅ Got it");
    expect(await row("dsa-01")).toMatchObject({ status: "got", due: null });
  });

  it("Again re-queues it 3 days later", async () => {
    await send(MON_0830);
    expect(await tap("study:again:dsa-01")).toBe("🔁 Again on Thu 10 Dec");
    expect(await row("dsa-01")).toMatchObject({ status: "again", due: "2026-12-10" });
  });

  it("Again again pushes the due date out", async () => {
    await send(MON_0830);
    await tap("study:again:dsa-01");
    await tap("study:again:dsa-01", day(3));
    expect((await row("dsa-01"))!.due).toBe("2026-12-13");
  });

  it("an unknown lesson changes nothing", async () => {
    expect(await tap("study:got:nope-01")).toBe("That lesson isn't in the pack any more");
    expect(await sentIds()).toEqual([]);
  });

  it("a lesson not sent yet can be marked; it then counts as delivered", async () => {
    await tap("study:got:sd-01");
    expect(await row("sd-01")).toMatchObject({ status: "got", sent_date: "2026-12-07" });
  });
});

describe("study: wiring", () => {
  it("is registered, and /study is in the command menu", async () => {
    const { modules } = await import("../src/core/registry");
    const { allCommands } = await import("../src/chat/telegram");
    expect(modules.some((m) => m.id === "study")).toBe(true);
    expect(makeStudyModule(FX).commands!.map((c) => c.name)).toEqual(["study", "almanac"]);
    expect(allCommands(modules)).toContainEqual({ command: "study", description: "Links to today's Strata set and quiz" });
  });

  it("a Got it tap through the Telegram webhook marks the lesson and shows a toast", async () => {
    const { handleTelegramWebhook } = await import("../src/chat/telegram");
    await store().setSecret("telegram.token", "123:abc");
    await store().setSecret("telegram.webhook_secret", "sec_1");
    await store().set("telegram", "chat_id", "42");
    const req = new Request("https://daybot.test/tg/webhook", {
      method: "POST",
      headers: { "content-type": "application/json", "X-Telegram-Bot-Api-Secret-Token": "sec_1" },
      body: JSON.stringify({ update_id: 2, callback_query: { id: "cb1", from: { id: 42 }, data: "a:study:got:dsa-01", message: { message_id: 9, chat: { id: 42 } } } }),
    });
    await handleTelegramWebhook(req, e, testDeps({ transport: t, now: fixedClock(MON_0830) }), [makeStudyModule(FX)]);
    expect(t.acks).toEqual(["✅ Got it"]);
    expect(await row("dsa-01")).toMatchObject({ status: "got" });
  });
});

describe("/almanac", () => {
  const API = "https://almanac-learn.vercel.app/api/public/daily-subject";
  async function run(fetch: typeof globalThis.fetch) {
    const ctx = await buildCtx(e, testDeps({ now: fixedClock(MON_0830), transport: t, fetch }));
    const cmd = makeStudyModule(FX).commands!.find((c) => c.name === "almanac")!;
    await cmd.run(ctx, "");
    return t.sent.at(-1)!;
  }
  it("sends today's subject in full, escaped, with only http(s) source links", async () => {
    const subject = {
      title: "Raft <consensus>", category: "Systems", difficulty: "hard", estimatedMinutes: 25, description: "Logs & leaders",
      sources: [{ label: "Wikipedia", url: "https://en.wikipedia.org/wiki/Raft" }, { label: "Bad", url: "javascript:alert(1)" }],
    };
    const m = await run(fakeFetch({ [`GET ${API}`]: () => json({ date: "2026-12-07", subject }) }));
    expect(m.text).toContain("<b>Raft &lt;consensus&gt;</b>");
    expect(m.text).toContain("Systems · hard · 25 min");
    expect(m.text).toContain("Logs &amp; leaders");
    expect(m.text).toContain('<a href="https://en.wikipedia.org/wiki/Raft">Wikipedia</a>');
    expect(m.text).not.toContain("javascript:");
    expect(m.buttons).toEqual([[{ label: "📖 Open Almanac", url: "https://almanac-learn.vercel.app/dashboard" }]]);
  });
  it("on failure says so and still offers the dashboard", async () => {
    const m = await run(fakeFetch({ [`GET ${API}`]: () => new Response("nope", { status: 404 }) }));
    expect(m.text).toContain("Couldn't fetch");
    expect(m.buttons![0]![0]!.label).toBe("📖 Open Almanac");
  });
});
