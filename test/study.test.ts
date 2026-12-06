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

// 2026-12-06 is a Sunday. 08:30 in Asia/Kolkata (the default timezone) is 03:00Z.
const SUN_0830 = "2026-12-06T03:00:00Z";
const MON_0830 = "2026-12-07T03:00:00Z";
const day = (n: number) => new Date(Date.parse(MON_0830) + n * 86400e3).toISOString();

const FX = fixtureLessons();
const byId = (id: string) => FX.find((l) => l.id === id)!;
const clone = (l: Lesson, id: string, num: number): Lesson => ({ ...l, id, num, title: `${l.title} ${num}` });
/** dsa-01..02, sd-01..02, read-01. */
const MORE: Lesson[] = [byId("dsa-01"), clone(byId("dsa-01"), "dsa-02", 2), byId("sd-01"), clone(byId("sd-01"), "sd-02", 2), byId("read-01")];

const ctxAt = (iso: string) => buildCtx(e, testDeps({ now: fixedClock(iso), transport: t }));
const action = (a: string): Incoming => ({ kind: "action", action: a, chat: "1", ref: { transport: "fake", chat: "1", ids: [1] } } as unknown as Incoming);
const row = (id: string) => e.DB.prepare("SELECT * FROM study WHERE id = ?").bind(id).first<{ status: string; due: string | null; sent_date: string }>();
const sentIds = async () => (await e.DB.prepare("SELECT id FROM study ORDER BY sent_at, rowid").all<{ id: string }>()).results.map((r) => r.id);

async function send(iso: string, lessons: readonly Lesson[] = FX) {
  await makeStudyModule(lessons).runSchedule!(await ctxAt(iso), "send");
}
async function now(iso: string, lessons: readonly Lesson[] = FX) {
  await makeStudyModule(lessons).commands![0]!.run(await ctxAt(iso), "");
}
async function tap(a: string, iso = MON_0830, lessons: readonly Lesson[] = FX) {
  const [, name, arg] = a.split(":");
  return makeStudyModule(lessons).actions![name!]!(await ctxAt(iso), arg!, action(a));
}

beforeEach(async () => {
  await e.DB.exec("DELETE FROM settings; DELETE FROM schedule_runs; DELETE FROM kv; DELETE FROM study;");
  await store().set("core", "public_url", "https://daybot.test");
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

describe("study: morning send", () => {
  it("runs once at 08:30 by default (in the owner's timezone)", async () => {
    await runDue(await ctxAt("2026-12-07T02:59:00Z"), [makeStudyModule(FX)]);
    expect(t.sent).toHaveLength(0);
    await runDue(await ctxAt(MON_0830), [makeStudyModule(FX)]);
    await runDue(await ctxAt("2026-12-07T03:05:00Z"), [makeStudyModule(FX)]);
    expect(t.sent).toHaveLength(1);
  });

  it("respects study.time", async () => {
    await store().set("study", "time", "09:00");
    await runDue(await ctxAt(MON_0830), [makeStudyModule(FX)]);
    expect(t.sent).toHaveLength(0);
    await runDue(await ctxAt("2026-12-07T03:30:00Z"), [makeStudyModule(FX)]);
    expect(t.sent).toHaveLength(1);
  });

  it("decides weekday vs weekend in the owner's timezone", async () => {
    // Sunday 20:00Z is already Monday 01:30 in Asia/Kolkata.
    await send("2026-12-06T20:00:00Z");
    expect(await sentIds()).toEqual(["dsa-01"]);
    await e.DB.exec("DELETE FROM study");
    await store().set("core", "timezone", "UTC");
    await send("2026-12-06T20:00:00Z");
    expect(await sentIds()).toEqual(["read-01"]);
  });

  it("Saturday and Sunday are both weekend days", async () => {
    await send("2026-12-05T03:00:00Z"); // Sat
    await e.DB.exec("DELETE FROM study");
    await send(SUN_0830);
    expect(t.sent.map((m) => m.title)).toEqual(["📚 Long read: The Dynamo paper", "📚 Long read: The Dynamo paper"]);
  });

  it("the message: track and title, summary, question, Read/Got it/Again; everything escaped", async () => {
    await send(MON_0830);
    expect(t.sent).toHaveLength(1);
    const m = t.sent[0]!;
    expect(m.html).toBe(true);
    expect(m.title).toBe("📚 DSA: Hash maps &amp; &lt;the&gt; two-sum pattern");
    expect(m.text).toBe("Trade memory for time: remember what you have seen so each lookup is O(1).\n\n❓ Why does two-sum with a hash map run in O(n) and not O(n²)?");
    expect(m.buttons).toEqual([
      [{ label: "📖 Read", url: "https://daybot.test/study/dsa-01" }, { label: "📖 Almanac", url: "https://almanac-learn.vercel.app/dashboard" }],
      [{ label: "✅ Got it", action: "study:got:dsa-01" }, { label: "🔁 Again", action: "study:again:dsa-01" }],
    ]);
    const r = await row("dsa-01");
    expect(r).toMatchObject({ status: "sent", sent_date: "2026-12-07" });
  });

  it("track labels for design and read", async () => {
    await send(SUN_0830);
    expect(t.sent[0]!.title).toBe("📚 Long read: The Dynamo paper");
    await send(MON_0830);
    await send(day(1));
    expect(t.sent[2]!.title).toBe("📚 System design: Caching: strategies and stampedes");
  });

  it("uses PUBLIC_URL when no origin was saved, and leaves Read out when neither is known", async () => {
    await e.DB.exec("DELETE FROM settings");
    const t2 = new FakeTransport();
    const ctx = await buildCtx({ ...e, PUBLIC_URL: "https://bot.example/" }, testDeps({ now: fixedClock(MON_0830), transport: t2 }));
    await makeStudyModule(FX).runSchedule!(ctx, "send");
    expect(t2.sent[0]!.buttons![0]![0]).toEqual({ label: "📖 Read", url: "https://bot.example/study/dsa-01" });
    await send(day(1));
    expect(t.sent[0]!.buttons).toEqual([
      [{ label: "📖 Almanac", url: "https://almanac-learn.vercel.app/dashboard" }],
      [{ label: "✅ Got it", action: "study:got:sd-01" }, { label: "🔁 Again", action: "study:again:sd-01" }],
    ]);
  });

  it("every callback fits Telegram's 64 bytes, including tgnotify's \"a:\" prefix", async () => {
    const bytes = (s: string) => new TextEncoder().encode(s).length;
    const edge = clone(byId("dsa-01"), "dsa-" + "1".repeat(49), 9); // "a:study:again:" + 53 = 67 bytes, "a:study:got:" + 53 = 65
    await send(MON_0830, [edge]);
    const actions = t.sent[0]!.buttons!.flat().flatMap((b) => ("action" in b ? [b.action] : []));
    expect(actions).toEqual([]);
    const ok = clone(byId("dsa-01"), "dsa-" + "1".repeat(46), 9); // "a:study:again:" + 50 = 64
    await send(day(1), [ok]);
    const fine = t.sent[1]!.buttons!.flat().flatMap((b) => ("action" in b ? [b.action] : []));
    expect(fine).toHaveLength(2);
    for (const a of fine) expect(bytes(`a:${a}`)).toBeLessThanOrEqual(64);
  });

  it("a failed send doesn't mark the lesson, so the retry sends it again", async () => {
    t.send = async () => { throw new Error("telegram down"); };
    await expect(send(MON_0830)).rejects.toThrow();
    expect(await sentIds()).toEqual([]);
  });

  it("zero lessons: nothing is sent", async () => {
    await send(MON_0830, []);
    expect(t.sent).toHaveLength(0);
  });
});

describe("study: Got it / Again", () => {
  it("Got it marks the lesson", async () => {
    await send(MON_0830);
    expect(await tap("study:got:dsa-01")).toBe("✅ Got it");
    expect(await row("dsa-01")).toMatchObject({ status: "got", due: null });
  });

  it("Again re-queues it 3 days later, with a 🔁 Review line on that morning only from then on", async () => {
    await send(MON_0830); // dsa-01
    expect(await tap("study:again:dsa-01")).toBe("🔁 Again on Thu 10 Dec");
    expect(await row("dsa-01")).toMatchObject({ status: "again", due: "2026-12-10" });
    await send(day(1)); // Tue: sd-01
    await send(day(2)); // Wed: nothing new on a weekday but read-01
    expect(t.sent.map((m) => m.text).join("\n")).not.toContain("🔁 Review");
    await e.DB.exec("DELETE FROM study WHERE id != 'dsa-01'");
    await send(day(3)); // Thu 10 Dec
    expect(t.sent.at(-1)!.text).toContain('🔁 Review: <a href="https://daybot.test/study/dsa-01">Hash maps &amp; &lt;the&gt; two-sum pattern</a>');
    await tap("study:got:dsa-01", day(3));
    await send(day(4));
    expect(t.sent.at(-1)!.text).not.toContain("🔁 Review");
  });

  it("a review shows on the one morning it's due, then stops; tapping Again re-queues it", async () => {
    await send(MON_0830); // dsa-01
    await tap("study:again:dsa-01"); // due Thu 10 Dec
    await send(day(3)); // Thu
    expect(t.sent.at(-1)!.text).toContain("🔁 Review:");
    expect(await row("dsa-01")).toMatchObject({ status: "sent", due: null });
    let n = t.sent.length;
    await send(day(4)); // Fri
    expect(t.sent.slice(n).map((m) => m.text ?? "").join("\n")).not.toContain("🔁 Review");
    expect(await tap("study:again:dsa-01", day(4))).toBe("🔁 Again on Mon 14 Dec");
    await send(day(7)); // Mon 14 Dec
    expect(t.sent.at(-1)!.text).toContain("🔁 Review:");
    n = t.sent.length;
    await send(day(8));
    expect(t.sent.slice(n).map((m) => m.text ?? "").join("\n")).not.toContain("🔁 Review");
  });

  it("an overdue review also shows once, and /study clears what it shows", async () => {
    await send(MON_0830);
    await tap("study:again:dsa-01");
    await now(day(5)); // two days overdue
    expect(t.sent.at(-1)!.text).toContain("🔁 Review:");
    const n = t.sent.length;
    await now(day(5));
    expect(t.sent.slice(n).map((m) => m.text ?? "").join("\n")).not.toContain("🔁 Review");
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

describe("study: when everything has been sent", () => {
  async function sendAll() {
    for (const id of ["dsa-01", "sd-01", "read-01"]) {
      await e.DB.prepare("INSERT INTO study (id, sent_at, sent_date, status) VALUES (?, 1, '2026-12-01', 'got')").bind(id).run();
    }
  }

  it("says so once, then stays quiet unless something is due", async () => {
    await sendAll();
    await send(MON_0830);
    expect(t.sent).toHaveLength(1);
    expect(t.sent[0]!.text).toContain("every lesson");
    await send(day(1));
    expect(t.sent).toHaveLength(1);
    await e.DB.exec("UPDATE study SET status = 'again', due = '2026-12-08' WHERE id = 'sd-01'");
    await send(day(1));
    expect(t.sent).toHaveLength(2);
    expect(t.sent[1]!.text).toContain("🔁 Review: <a href=\"https://daybot.test/study/sd-01\">Caching: strategies and stampedes</a>");
    expect(t.sent[1]!.text).not.toContain("every lesson");
  });

  it("the all-sent message lists what's due", async () => {
    await sendAll();
    await e.DB.exec("UPDATE study SET status = 'again', due = '2026-12-07' WHERE id = 'read-01'");
    await send(MON_0830);
    expect(t.sent[0]!.text).toContain("every lesson");
    expect(t.sent[0]!.text).toContain("🔁 Review:");
  });

  it("a bigger pack later sends new lessons, and says 'all sent' again when they run out", async () => {
    await sendAll();
    await send(MON_0830);
    await send(day(1), MORE);
    expect(t.sent[1]!.title).toContain("DSA");
  });
});

describe("study: /study", () => {
  it("is registered as a command", () => {
    expect(makeStudyModule(FX).commands!.map((c) => c.name)).toEqual(["study", "almanac"]);
  });

  it("on a Sunday it still alternates dsa and design, then falls back to read", async () => {
    await now(SUN_0830);
    await now(SUN_0830);
    await now(SUN_0830);
    expect(await sentIds()).toEqual(["dsa-01", "sd-01", "read-01"]);
  });

  it("doesn't stop the morning send", async () => {
    await now("2026-12-07T01:00:00Z");
    await runDue(await ctxAt(MON_0830), [makeStudyModule(FX)]);
    expect(await sentIds()).toEqual(["dsa-01", "sd-01"]);
  });

  it("includes due reviews", async () => {
    await send(MON_0830);
    await tap("study:again:dsa-01");
    await now(day(3));
    expect(t.sent.at(-1)!.text).toContain("🔁 Review:");
  });

  it("when all are sent it always answers; with no lessons it says so", async () => {
    await now(MON_0830, []);
    expect(t.sent[0]!.text).toBe("No lessons yet.");
    for (let i = 0; i < 3; i++) await now(MON_0830);
    await now(MON_0830);
    await now(MON_0830);
    expect(t.sent.slice(-2).map((m) => m.text)).toEqual([expect.stringContaining("every lesson"), expect.stringContaining("every lesson")]);
  });
});

describe("study: wiring", () => {
  it("is registered, and /study is in the command menu", async () => {
    const { modules } = await import("../src/core/registry");
    const { allCommands } = await import("../src/chat/telegram");
    expect(modules.some((m) => m.id === "study")).toBe(true);
    expect(allCommands(modules)).toContainEqual({ command: "study", description: "Send the next study lesson now" });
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

describe("study: Almanac topic", () => {
  const API = "https://almanac-learn.vercel.app/api/public/daily-subject";
  const subject = { title: "Raft <consensus> & logs", category: "Distributed systems", difficulty: "hard", estimatedMinutes: 25, description: "d", sources: [] };
  async function sendWith(iso: string, fetch: typeof globalThis.fetch) {
    const ctx = await buildCtx(e, testDeps({ now: fixedClock(iso), transport: t, fetch }));
    await makeStudyModule(FX).runSchedule!(ctx, "send");
  }
  const almanacBtn = () => t.sent[0]!.buttons!.flat().filter((b) => b.label === "📖 Almanac");

  it("adds the line (escaped) and the button on success", async () => {
    const f = fakeFetch({ [`GET ${API}`]: () => json({ date: "2026-12-07", subject }) });
    await sendWith(MON_0830, f);
    expect(t.sent[0]!.text).toContain("📖 Almanac today: Raft &lt;consensus&gt; &amp; logs · Distributed systems · 25 min");
    expect(almanacBtn()).toHaveLength(1);
  });

  it("asks for the UTC date: an 08:30 IST run and a 00:30 IST run both ask for the UTC calendar day", async () => {
    const f = fakeFetch({ [`GET ${API}`]: () => json({ date: "x", subject }) });
    await sendWith(MON_0830, f);
    expect(new URL(f.calls[0]!.url).searchParams.get("date")).toBe("2026-12-07");
    await e.DB.exec("DELETE FROM study");
    const f2 = fakeFetch({ [`GET ${API}`]: () => json({ date: "x", subject }) });
    await sendWith("2026-12-07T19:00:00Z", f2); // 00:30 IST on the 8th, still the 7th in UTC
    expect(new URL(f2.calls[0]!.url).searchParams.get("date")).toBe("2026-12-07");
  });

  it("still sends the lesson, keeps the button and leaves the line out on 404, bad shape and timeout", async () => {
    const bad: Record<string, typeof globalThis.fetch> = {
      "404": fakeFetch({ [`GET ${API}`]: () => json({ error: "none" }, 404) }),
      shape: fakeFetch({ [`GET ${API}`]: () => json({ subject: { title: 5 } }) }),
      timeout: (async () => { throw new DOMException("timed out", "TimeoutError"); }) as unknown as typeof fetch,
    };
    for (const [name, f] of Object.entries(bad)) {
      t = new FakeTransport();
      await e.DB.exec("DELETE FROM study");
      await sendWith(MON_0830, f);
      expect(t.sent, name).toHaveLength(1);
      expect(t.sent[0]!.text, name).not.toContain("Almanac");
      expect(almanacBtn(), name).toHaveLength(1);
    }
  });

  it("passes a timeout signal", async () => {
    let signal: AbortSignal | null | undefined;
    await sendWith(MON_0830, (async (_u: unknown, init?: RequestInit) => { signal = init?.signal; return json({ subject }); }) as unknown as typeof fetch);
    expect(signal).toBeInstanceOf(AbortSignal);
  });

  it("the setting turns the line, the button and the fetch off", async () => {
    await store().set("study", "almanac", "off");
    const f = fakeFetch({});
    await sendWith(MON_0830, f);
    expect(f.calls).toHaveLength(0);
    expect(t.sent[0]!.text).not.toContain("Almanac");
    expect(almanacBtn()).toHaveLength(0);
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
