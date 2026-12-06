import { beforeEach, describe, expect, it } from "vitest";
import { makeSessionCookie } from "../src/auth/session";
import { GOOGLE_TOKEN, GOOGLE_USERINFO } from "../src/auth/google";
import { buildCtx } from "../src/core/ctx";
import type { Ctx } from "../src/core/module";
import { runDue } from "../src/core/scheduler";
import { Store } from "../src/core/store";
import { localDayRange } from "../src/core/time";
import { parseIcs } from "../src/modules/calendar/ical";
import { calendarModule, todayEvents } from "../src/modules/calendar/index";
import { handleFetch } from "../src/web/routes";
import gEvents from "./fixtures/google-events.json";
import icsText from "./fixtures/personal.ics?raw";
import { FakeTransport, fakeFetch, fixedClock, json, testDeps, testEnv } from "./helpers";

const e = testEnv();
const store = () => new Store(e.DB, e.APP_KEY);
const TZ = "Asia/Kolkata";
const ICS_URL = "GET https://cal.example.com/personal.ics";
const G_EVENTS = "GET https://www.googleapis.com/calendar/v3/calendars/primary/events";
const ist = (date: string, hhmm: string) => new Date(`${date}T${hhmm}:00+05:30`).toISOString();

let t: FakeTransport;
async function ctxAt(iso: string, routes: Parameters<typeof fakeFetch>[0]): Promise<Ctx & { calls: Request[] }> {
  const f = fakeFetch(routes);
  const ctx = await buildCtx(e, testDeps({ fetch: f, now: fixedClock(iso), transport: t }));
  return Object.assign(ctx, { calls: f.calls });
}
const okRoutes = () => ({
  [`POST ${GOOGLE_TOKEN}`]: () => json({ access_token: "at" }),
  [G_EVENTS]: () => json(gEvents),
  [ICS_URL]: () => new Response(icsText, { headers: { "content-type": "text/calendar" } }),
});

beforeEach(async () => {
  await e.DB.exec("DELETE FROM settings; DELETE FROM secrets; DELETE FROM kv; DELETE FROM schedule_runs; DELETE FROM google_connections;");
  await e.DB.prepare("INSERT INTO google_connections (email, label, calendars, status) VALUES ('me@work.example', 'Work', '[\"primary\"]', 'ok')").run();
  await store().setSecret("google.refresh.me@work.example", "rt-1");
  await store().set("calendar", "ical_sources", "Personal | https://cal.example.com/personal.ics");
  t = new FakeTransport();
});

describe("parseIcs", () => {
  const day = (d: string) => localDayRange(d, TZ);

  it("expands a weekly TZID standup on weekdays only, honours EXDATE, unfolds lines", () => {
    const mon = parseIcs(icsText, "Personal", day("2026-12-07"), TZ, "owner@example.com");
    const standup = mon.filter((x) => x.title.startsWith("Daily standup"));
    expect(standup).toHaveLength(1);
    expect(standup[0].start.toISOString()).toBe("2026-12-07T05:00:00.000Z");
    expect(standup[0].title).toBe("Daily standup with the platform team and friends");
    expect(parseIcs(icsText, "Personal", day("2026-12-06"), TZ).filter((x) => x.title.startsWith("Daily"))).toEqual([]);
    expect(parseIcs(icsText, "Personal", day("2026-12-08"), TZ).filter((x) => x.title.startsWith("Daily"))).toEqual([]); // EXDATE
    expect(parseIcs(icsText, "Personal", day("2026-12-09"), TZ).filter((x) => x.title.startsWith("Daily"))).toHaveLength(1);
  });

  it("declined only when the owner declined; all-day flagged; URL kept as link", () => {
    const mon = parseIcs(icsText, "Personal", day("2026-12-07"), TZ, "owner@example.com");
    expect(mon.find((x) => x.title === "Design review")?.declined).toBe(true);
    const lunch = mon.find((x) => x.title === "Lunch")!;
    expect(lunch.declined).toBe(false);
    expect(lunch.link).toBe("https://meet.google.com/abc-defg-hij");
    expect(mon.find((x) => x.title === "Offsite")?.allDay).toBe(true);
  });

  it("only https links become Join links", () => {
    const ics = ["BEGIN:VCALENDAR", "BEGIN:VEVENT", "UID:x", "DTSTART:20261207T050000Z", "DTEND:20261207T053000Z", "SUMMARY:Bad", "URL:javascript:alert(1)", "END:VEVENT",
      "BEGIN:VEVENT", "UID:y", "DTSTART:20261207T060000Z", "DTEND:20261207T063000Z", "SUMMARY:Rel", "URL:/meet/123", "END:VEVENT", "END:VCALENDAR"].join("\n");
    expect(parseIcs(ics, "x", day("2026-12-07"), TZ).map((x) => x.link)).toEqual([undefined, undefined]);
  });

  it("a UTC DTSTART expands BYDAY in UTC (RFC 5545), not on the owner's local weekday", () => {
    const ics = ["BEGIN:VCALENDAR", "BEGIN:VEVENT", "UID:w", "DTSTART:20261123T230000Z", "DTEND:20261123T233000Z", "RRULE:FREQ=WEEKLY;BYDAY=MO", "SUMMARY:US sync", "END:VEVENT", "END:VCALENDAR"].join("\n");
    // Mon 23:00Z = Tue 04:30 IST
    expect(parseIcs(ics, "x", day("2026-12-07"), TZ)).toEqual([]);
    expect(parseIcs(ics, "x", day("2026-12-08"), TZ).map((x) => x.start.toISOString())).toEqual(["2026-12-07T23:00:00.000Z"]);
  });

  it("a cancelled single occurrence of a series is removed", () => {
    const ics = ["BEGIN:VCALENDAR", "BEGIN:VEVENT", "UID:s", "DTSTART;TZID=Asia/Kolkata:20261201T100000", "DTEND;TZID=Asia/Kolkata:20261201T101500", "RRULE:FREQ=DAILY", "SUMMARY:Standup", "END:VEVENT",
      "BEGIN:VEVENT", "UID:s", "RECURRENCE-ID;TZID=Asia/Kolkata:20261207T100000", "DTSTART;TZID=Asia/Kolkata:20261207T100000", "DTEND;TZID=Asia/Kolkata:20261207T101500", "STATUS:CANCELLED", "SUMMARY:Standup", "END:VEVENT", "END:VCALENDAR"].join("\n");
    expect(parseIcs(ics, "x", day("2026-12-07"), TZ)).toEqual([]);
    expect(parseIcs(ics, "x", day("2026-12-08"), TZ)).toHaveLength(1);
  });

  it("a moved occurrence shows at its new time only", () => {
    const ics = ["BEGIN:VCALENDAR", "BEGIN:VEVENT", "UID:m", "DTSTART;TZID=Asia/Kolkata:20261201T100000", "DTEND;TZID=Asia/Kolkata:20261201T101500", "RRULE:FREQ=DAILY", "SUMMARY:Standup", "END:VEVENT",
      "BEGIN:VEVENT", "UID:m", "RECURRENCE-ID;TZID=Asia/Kolkata:20261207T100000", "DTSTART;TZID=Asia/Kolkata:20261207T113000", "DTEND;TZID=Asia/Kolkata:20261207T114500", "SUMMARY:Standup (moved)", "END:VEVENT", "END:VCALENDAR"].join("\n");
    expect(parseIcs(ics, "x", day("2026-12-07"), TZ).map((x) => `${x.title}@${x.start.toISOString()}`)).toEqual(["Standup (moved)@2026-12-07T06:00:00.000Z"]);
  });

  it("parses a large feed quickly (Workers CPU budget)", () => {
    const lines = ["BEGIN:VCALENDAR"];
    for (let i = 0; i < 4000; i++) {
      const d = new Date(Date.UTC(2020, 0, 1) + i * 86400e3 / 2).toISOString().slice(0, 10).replace(/-/g, "");
      lines.push("BEGIN:VEVENT", `UID:e${i}`, `DTSTART;TZID=America/New_York:${d}T090000`, `DTEND;TZID=America/New_York:${d}T093000`, `SUMMARY:Event ${i}`, "END:VEVENT");
    }
    for (let i = 0; i < 300; i++) {
      lines.push("BEGIN:VEVENT", `UID:r${i}`, "DTSTART;TZID=Europe/London:20200106T090000", "DTEND;TZID=Europe/London:20200106T093000", "RRULE:FREQ=WEEKLY;BYDAY=MO,WE", `EXDATE;TZID=Europe/London:20200108T090000`, `SUMMARY:Series ${i}`, "END:VEVENT");
    }
    lines.push("END:VCALENDAR");
    const text = lines.join("\r\n");
    parseIcs(text, "x", day("2026-12-07"), TZ); // warm up
    const t0 = performance.now();
    const out = parseIcs(text, "x", day("2026-12-07"), TZ);
    const ms = performance.now() - t0;
    expect(out.filter((x) => x.title.startsWith("Series"))).toHaveLength(300);
    expect(ms).toBeLessThan(60);
  });

  const one = (uid: string, start: string, rrule: string, tzid = "Asia/Kolkata") => ["BEGIN:VEVENT", `UID:${uid}`, `DTSTART;TZID=${tzid}:${start}`, "DURATION:PT30M", `RRULE:${rrule}`, `SUMMARY:${uid}`, "END:VEVENT"];
  const cal = (...evs: string[][]) => ["BEGIN:VCALENDAR", ...evs.flat(), "END:VCALENDAR"].join("\n");
  const titlesOn = (ics: string, d: string) => parseIcs(ics, "x", day(d), TZ).map((x) => x.title).sort();

  it("MONTHLY: same day of month by default, skipping months without it; BYMONTHDAY incl. negative", () => {
    const ics = cal(one("thirty-first", "20260131T100000", "FREQ=MONTHLY"), one("rent", "20260107T090000", "FREQ=MONTHLY;BYMONTHDAY=7"), one("last-day", "20260131T180000", "FREQ=MONTHLY;BYMONTHDAY=-1"));
    expect(titlesOn(ics, "2026-12-31")).toEqual(["last-day", "thirty-first"]);
    expect(titlesOn(ics, "2026-11-30")).toEqual(["last-day"]); // November has no 31st
    expect(titlesOn(ics, "2026-12-07")).toEqual(["rent"]);
  });

  it("MONTHLY BYDAY with an ordinal: 2nd Tuesday, last Friday", () => {
    const ics = cal(one("second-tue", "20260908T100000", "FREQ=MONTHLY;BYDAY=2TU"), one("last-fri", "20260925T170000", "FREQ=MONTHLY;BYDAY=-1FR"));
    expect(titlesOn(ics, "2026-12-08")).toEqual(["second-tue"]);
    expect(titlesOn(ics, "2026-12-01")).toEqual([]); // 1st Tuesday
    expect(titlesOn(ics, "2026-12-25")).toEqual(["last-fri"]);
    expect(titlesOn(ics, "2026-12-18")).toEqual([]);
  });

  it("MONTHLY honours INTERVAL and COUNT", () => {
    const ics = cal(one("quarterly", "20260906T100000", "FREQ=MONTHLY;INTERVAL=3"), one("three", "20261006T100000", "FREQ=MONTHLY;COUNT=3"), one("two", "20261006T110000", "FREQ=MONTHLY;COUNT=2"));
    expect(titlesOn(ics, "2026-12-06")).toEqual(["quarterly", "three"]);
    expect(titlesOn(ics, "2026-11-06")).toEqual(["three", "two"]);
  });

  it("YEARLY: same date each year, INTERVAL, and BYMONTH + BYDAY", () => {
    const ics = cal(one("birthday", "20201206T090000", "FREQ=YEARLY"), one("biennial", "20211206T090000", "FREQ=YEARLY;INTERVAL=2"), one("thanksgiving", "20201126T120000", "FREQ=YEARLY;BYMONTH=11;BYDAY=4TH"));
    expect(titlesOn(ics, "2026-12-06")).toEqual(["birthday"]);
    expect(titlesOn(ics, "2027-12-06")).toEqual(["biennial", "birthday"]);
    expect(titlesOn(ics, "2026-11-26")).toEqual(["thanksgiving"]);
  });

  it("Windows timezone names (Outlook feeds) map to IANA zones", () => {
    const ics = cal(one("outlook", "20261206T100000", "FREQ=DAILY;COUNT=1", "India Standard Time"), one("pst", "20261206T080000", "FREQ=DAILY;COUNT=1", "Pacific Standard Time"));
    const out = parseIcs(ics, "x", localDayRange("2026-12-06", "UTC"), "UTC");
    expect(out.map((x) => `${x.title}@${x.start.toISOString()}`)).toEqual(["outlook@2026-12-06T04:30:00.000Z", "pst@2026-12-06T16:00:00.000Z"]);
  });

  it("handles DAILY with COUNT and UNTIL", () => {
    const ics = ["BEGIN:VCALENDAR", "BEGIN:VEVENT", "UID:d", "DTSTART:20261205T030000Z", "DTEND:20261205T033000Z", "RRULE:FREQ=DAILY;COUNT=2", "SUMMARY:Gym", "END:VEVENT",
      "BEGIN:VEVENT", "UID:u", "DTSTART:20261201T040000Z", "DTEND:20261201T043000Z", "RRULE:FREQ=DAILY;INTERVAL=2;UNTIL=20261207T000000Z", "SUMMARY:Alt", "END:VEVENT", "END:VCALENDAR"].join("\n");
    expect(parseIcs(ics, "x", day("2026-12-06"), TZ).map((x) => x.title)).toEqual(["Gym"]);
    expect(parseIcs(ics, "x", day("2026-12-07"), TZ).map((x) => x.title)).toEqual([]);
    expect(parseIcs(ics, "x", day("2026-12-05"), TZ).map((x) => x.title).sort()).toEqual(["Alt", "Gym"]);
  });
});

describe("todayEvents + digest", () => {
  it("merges google + ical, drops declined/all-day/cancelled, sorts by start", async () => {
    const ctx = await ctxAt(ist("2026-12-07", "05:45"), okRoutes());
    const { events, warnings } = await todayEvents(ctx);
    expect(warnings).toEqual([]);
    expect(events.map((x) => `${x.source}:${x.title}`)).toEqual([
      "Work:1:1 with lead", "Personal:Daily standup with the platform team and friends", "Work:Vendor call", "Personal:Lunch",
    ]);
    const s = await calendarModule.digest!(ctx);
    expect(s).toMatchObject({ heading: "📅 Today" });
    const sec = s as { lines: string[]; buttons: { label: string; url: string }[][] };
    expect(sec.lines[0]).toBe("09:00–09:30  1:1 with lead  (Work)");
    expect(sec.buttons.map((r) => r[0].url)).toEqual(["https://meet.google.com/xyz-abcd-efg", "https://zoom.example/j/1", "https://meet.google.com/abc-defg-hij"]);
  });

  it("no calendars connected → says so; connected but empty → No meetings", async () => {
    await e.DB.exec("DELETE FROM google_connections; DELETE FROM settings;");
    const s = await calendarModule.digest!(await ctxAt(ist("2026-12-07", "05:45"), {}));
    expect(s).toEqual({ heading: "📅 Today", lines: ["no calendars connected — add one in setup"] });
    await store().set("calendar", "ical_sources", "Personal | https://cal.example.com/personal.ics");
    const empty = await calendarModule.digest!(await ctxAt(ist("2026-12-06", "05:45"), { [ICS_URL]: () => new Response("BEGIN:VCALENDAR\nEND:VCALENDAR") }));
    expect(empty).toEqual({ heading: "📅 Today", lines: ["No meetings 🎉"] });
  });

  it("invalid_grant: warning line, status reconnect, iCal still shown", async () => {
    const ctx = await ctxAt(ist("2026-12-07", "05:45"), { ...okRoutes(), [`POST ${GOOGLE_TOKEN}`]: () => json({ error: "invalid_grant" }, 400) });
    const s = (await calendarModule.digest!(ctx)) as { lines: string[] };
    expect(s.lines).toContain("⚠️ me@work.example: reconnect in setup");
    expect(s.lines.some((l) => l.includes("Daily standup"))).toBe(true);
    const row = await e.DB.prepare("SELECT status FROM google_connections WHERE email = 'me@work.example'").first<{ status: string }>();
    expect(row?.status).toBe("reconnect");
  });
});

describe("digest reuses the calendar cache", () => {
  it("a fresh cache means no calendar fetches for the digest", async () => {
    await e.DB.exec("DELETE FROM google_connections;");
    await todayEvents(await ctxAt(ist("2026-12-07", "05:44"), okRoutes()));
    const c = await ctxAt(ist("2026-12-07", "05:45"), okRoutes());
    const s = (await calendarModule.digest!(c)) as { lines: string[] };
    expect(s.lines.some((l) => l.includes("Daily standup"))).toBe(true);
    expect(c.calls).toHaveLength(0);
  });
});

describe("calendar cache follows the setup", () => {
  it("connecting a calendar or changing iCal feeds refetches instead of serving the old cache", async () => {
    await e.DB.exec("DELETE FROM google_connections;");
    await todayEvents(await ctxAt(ist("2026-12-07", "05:40"), okRoutes()));

    await e.DB.prepare("INSERT INTO google_connections (email, label, calendars, status) VALUES ('me@work.example', 'Work', '[\"primary\"]', 'ok')").run();
    const c1 = await ctxAt(ist("2026-12-07", "05:41"), okRoutes());
    const s1 = (await calendarModule.digest!(c1)) as { lines: string[] };
    expect(c1.calls.some((r) => r.url.startsWith("https://www.googleapis.com/calendar"))).toBe(true);
    expect(s1.lines.length).toBeGreaterThan(0);

    const c2 = await ctxAt(ist("2026-12-07", "05:42"), okRoutes());
    await calendarModule.digest!(c2);
    expect(c2.calls).toHaveLength(0); // unchanged setup: cache hit

    await store().set("calendar", "ical_sources", "");
    const c3 = await ctxAt(ist("2026-12-07", "05:43"), okRoutes());
    await calendarModule.digest!(c3);
    expect(c3.calls.some((r) => r.url.includes("personal.ics"))).toBe(false);
    expect(c3.calls.length).toBeGreaterThan(0); // feeds changed: refetched
  });
});

describe("ping", () => {
  it("pings once 10 minutes before, and reuses cached events", async () => {
    await e.DB.exec("DELETE FROM google_connections;");
    const c1 = await ctxAt(ist("2026-12-07", "10:20"), okRoutes());
    await runDue(c1, [calendarModule]);
    expect(t.sent).toHaveLength(1);
    expect(t.sent[0].text).toBe("⏰ in 10 min: Daily standup with the platform team and friends");
    const c2 = await ctxAt(ist("2026-12-07", "10:21"), okRoutes());
    await runDue(c2, [calendarModule]);
    expect(t.sent).toHaveLength(1);
    expect(c2.calls).toHaveLength(0); // served from the 5-minute cache
  });
});

describe("google connection flow", () => {
  it("connect requires the owner and uses a cal: state with offline access", async () => {
    const anon = await handleFetch(new Request("https://daybot.test/auth/google/start?cal=1"), e, testDeps());
    expect(anon.headers.get("location")).toBe("/login");
    const cookie = (await makeSessionCookie(e.SESSION_SECRET, "owner@example.com", new Date("2026-12-06T00:15:00Z"))).split(";")[0];
    const res = await handleFetch(new Request("https://daybot.test/auth/google/start?cal=1", { headers: { cookie } }), e, testDeps());
    const loc = new URL(res.headers.get("location")!);
    expect(loc.searchParams.get("state")).toMatch(/^cal:/);
    expect(loc.searchParams.get("access_type")).toBe("offline");
    expect(loc.searchParams.get("scope")).toContain("calendar.readonly");
  });

  it("callback stores the refresh token and the connection for any Google account", async () => {
    const cookie = (await makeSessionCookie(e.SESSION_SECRET, "owner@example.com", new Date("2026-12-06T00:15:00Z"))).split(";")[0];
    const f = fakeFetch({
      [`POST ${GOOGLE_TOKEN}`]: () => json({ access_token: "at", refresh_token: "rt-new" }),
      [`GET ${GOOGLE_USERINFO}`]: () => json({ email: "Someone@Corp.example", email_verified: true }),
    });
    const res = await handleFetch(new Request("https://daybot.test/auth/google/callback?code=c&state=cal:abc", { headers: { cookie: `${cookie}; oauth_state=cal:abc` } }),
      e, testDeps({ fetch: f }));
    expect(res.status).toBe(303);
    expect(await store().getSecret("google.refresh.someone@corp.example")).toBe("rt-new");
    const row = await e.DB.prepare("SELECT label, status FROM google_connections WHERE email = 'someone@corp.example'").first<{ label: string; status: string }>();
    expect(row).toEqual({ label: "corp.example", status: "ok" });
  });
});
