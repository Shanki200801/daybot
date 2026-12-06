import { safeUrl } from "../../core/send";
import { localParts, zonedToUtc } from "../../core/time";
import type { CalEvent, Range } from "./types";

export type { CalEvent } from "./types";

interface Prop { name: string; params: Record<string, string>; value: string }
interface Stamp { at: Date; allDay: boolean; tz: string; date: string; time: string }

const WEEKDAY: Record<string, number> = { SU: 0, MO: 1, TU: 2, WE: 3, TH: 4, FR: 5, SA: 6 };
const MAX_STEPS = 20000;

function addDaysNum(yyyymmdd: number, n: number): number {
  const y = Math.floor(yyyymmdd / 10000), m = Math.floor(yyyymmdd / 100) % 100, d = yyyymmdd % 100;
  const t = new Date(Date.UTC(y, m - 1, d + n));
  return t.getUTCFullYear() * 10000 + (t.getUTCMonth() + 1) * 100 + t.getUTCDate();
}

function parseLine(line: string): Prop | null {
  let i = 0, inQuote = false;
  for (; i < line.length; i++) {
    const c = line[i];
    if (c === '"') inQuote = !inQuote;
    else if (c === ":" && !inQuote) break;
  }
  if (i >= line.length) return null;
  const [name, ...rawParams] = line.slice(0, i).split(";");
  const params: Record<string, string> = {};
  for (const p of rawParams) {
    const eq = p.indexOf("=");
    if (eq > 0) params[p.slice(0, eq).toUpperCase()] = p.slice(eq + 1).replace(/^"|"$/g, "");
  }
  return { name: name.toUpperCase(), params, value: line.slice(i + 1) };
}

const unescape = (v: string) => v.replace(/\\n/gi, " ").replace(/\\([,;\\])/g, "$1").trim();

/** Windows zone names (Outlook / Exchange feeds) → IANA. The common ones; others fall back to the owner's zone. */
const WINDOWS_TZ: Record<string, string> = {
  "India Standard Time": "Asia/Kolkata", "Sri Lanka Standard Time": "Asia/Colombo", "Nepal Standard Time": "Asia/Kathmandu",
  "Pacific Standard Time": "America/Los_Angeles", "Mountain Standard Time": "America/Denver", "US Mountain Standard Time": "America/Phoenix",
  "Central Standard Time": "America/Chicago", "Eastern Standard Time": "America/New_York", "Atlantic Standard Time": "America/Halifax",
  "GMT Standard Time": "Europe/London", "Greenwich Standard Time": "Atlantic/Reykjavik", "UTC": "UTC", "Coordinated Universal Time": "UTC",
  "W. Europe Standard Time": "Europe/Berlin", "Romance Standard Time": "Europe/Paris", "Central Europe Standard Time": "Europe/Budapest",
  "Central European Standard Time": "Europe/Warsaw", "E. Europe Standard Time": "Europe/Chisinau", "FLE Standard Time": "Europe/Kiev",
  "GTB Standard Time": "Europe/Bucharest", "Russian Standard Time": "Europe/Moscow", "Turkey Standard Time": "Europe/Istanbul",
  "Arabian Standard Time": "Asia/Dubai", "Arab Standard Time": "Asia/Riyadh", "Israel Standard Time": "Asia/Jerusalem",
  "Pakistan Standard Time": "Asia/Karachi", "Bangladesh Standard Time": "Asia/Dhaka", "SE Asia Standard Time": "Asia/Bangkok",
  "Singapore Standard Time": "Asia/Singapore", "China Standard Time": "Asia/Shanghai", "Taipei Standard Time": "Asia/Taipei",
  "Tokyo Standard Time": "Asia/Tokyo", "Korea Standard Time": "Asia/Seoul", "W. Australia Standard Time": "Australia/Perth",
  "AUS Eastern Standard Time": "Australia/Sydney", "E. Australia Standard Time": "Australia/Brisbane", "New Zealand Standard Time": "Pacific/Auckland",
  "SA Pacific Standard Time": "America/Bogota", "E. South America Standard Time": "America/Sao_Paulo", "South Africa Standard Time": "Africa/Johannesburg",
};

const tzOk = new Map<string, boolean>();
function validTz(tz: string | undefined): tz is string {
  if (!tz) return false;
  let ok = tzOk.get(tz);
  if (ok === undefined) {
    try { new Intl.DateTimeFormat("en-US", { timeZone: tz }); ok = true; } catch { ok = false; }
    tzOk.set(tz, ok);
  }
  return ok;
}

/** One DTSTART/DTEND/EXDATE value → instant plus its wall-clock form in the event's zone. */
function stamp(value: string, params: Record<string, string>, fallbackTz: string): Stamp | null {
  const v = value.trim();
  const tzid = params.TZID ? (WINDOWS_TZ[params.TZID] ?? params.TZID) : undefined;
  const tz = validTz(tzid) ? tzid : fallbackTz;
  let m = /^(\d{4})(\d{2})(\d{2})$/.exec(v);
  if (m || params.VALUE === "DATE") {
    m ??= /^(\d{4})(\d{2})(\d{2})/.exec(v);
    if (!m) return null;
    const date = `${m[1]}-${m[2]}-${m[3]}`;
    return { at: zonedToUtc(date, "00:00", fallbackTz), allDay: true, tz: fallbackTz, date, time: "00:00:00" };
  }
  m = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})(Z?)$/.exec(v);
  if (!m) return null;
  const date = `${m[1]}-${m[2]}-${m[3]}`;
  const time = `${m[4]}:${m[5]}:${m[6]}`;
  if (m[7] === "Z") {
    // RFC 5545: a UTC-anchored series recurs in UTC.
    return { at: new Date(`${date}T${time}Z`), allDay: false, tz: "UTC", date, time };
  }
  return { at: zonedToUtc(date, time, tz), allDay: false, tz, date, time };
}

function duration(v: string): number {
  const m = /^([+-])?P(?:(\d+)W)?(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$/.exec(v.trim());
  if (!m) return 0;
  const [, sign, w, d, h, mi, s] = m;
  const ms = ((+(w ?? 0) * 7 + +(d ?? 0)) * 86400 + +(h ?? 0) * 3600 + +(mi ?? 0) * 60 + +(s ?? 0)) * 1000;
  return sign === "-" ? -ms : ms;
}

const dayNum = (date: string) => Date.UTC(+date.slice(0, 4), +date.slice(5, 7) - 1, +date.slice(8, 10)) / 86400e3;
const weekdayOf = (date: string) => new Date(dayNum(date) * 86400e3).getUTCDay();
const daysInMonth = (y: number, m: number) => new Date(Date.UTC(y, m, 0)).getUTCDate();

interface DayRule { ord: number; wd: number } // ord 0 = every such weekday
function dayRules(byday: string | undefined): DayRule[] {
  const out: DayRule[] = [];
  for (const t of (byday ?? "").split(",")) {
    const m = /^([+-]?\d+)?(SU|MO|TU|WE|TH|FR|SA)$/.exec(t.trim());
    if (m) out.push({ ord: m[1] ? parseInt(m[1], 10) : 0, wd: WEEKDAY[m[2]] });
  }
  return out;
}
/** Does `date` match a BYDAY rule, counting the nth weekday within its month or its year? */
function dayRuleHit(rules: DayRule[], date: string, scope: "month" | "year"): boolean {
  const y = +date.slice(0, 4), m = +date.slice(5, 7), d = +date.slice(8, 10);
  const wd = weekdayOf(date);
  const pos = scope === "month" ? d : dayNum(date) - dayNum(`${y}-01-01`) + 1;
  const len = scope === "month" ? daysInMonth(y, m) : dayNum(`${y + 1}-01-01`) - dayNum(`${y}-01-01`);
  return rules.some((r) => r.wd === wd && (r.ord === 0 || (r.ord > 0 ? Math.floor((pos - 1) / 7) + 1 === r.ord : Math.floor((len - pos) / 7) + 1 === -r.ord)));
}
const nums = (v: string | undefined) => (v ?? "").split(",").map((x) => parseInt(x, 10)).filter((n) => Number.isFinite(n) && n !== 0);

interface RawEvent { props: Prop[] }

/**
 * Parses an iCalendar feed into the events overlapping `range`.
 * Supports DTSTART/DTEND/DURATION (UTC, TZID, floating, all-day), RRULE FREQ=DAILY|WEEKLY
 * (INTERVAL, BYDAY, UNTIL, COUNT), EXDATE, RECURRENCE-ID overrides and STATUS:CANCELLED.
 * Other frequencies yield only their first instance.
 */
export function parseIcs(text: string, source: string, range: Range, tz: string, ownerEmail?: string): CalEvent[] {
  // Cheap window on raw dates: one-off events more than a day away are skipped before any parsing.
  const lo = +localParts(range.start, tz).date.replace(/-/g, "") , hi = +localParts(new Date(range.end.getTime() - 1), tz).date.replace(/-/g, "");
  const near = (yyyymmdd: number) => yyyymmdd >= addDaysNum(lo, -2) && yyyymmdd <= addDaysNum(hi, 2);

  const raws: RawEvent[] = [];
  const body = text.replace(/\r\n/g, "\n").replace(/\n[ \t]/g, "");
  let pos = 0;
  for (;;) {
    const b = body.indexOf("BEGIN:VEVENT", pos);
    if (b < 0) break;
    const e = body.indexOf("END:VEVENT", b);
    if (e < 0) break;
    pos = e + 10;
    const block = body.slice(b + 12, e);
    if (!block.includes("\nRRULE") && !block.includes("\nRECURRENCE-ID")) {
      const m = /\nDTSTART[^:\n]*:(\d{8})/.exec(block);
      if (m && !near(+m[1])) continue;
    }
    const ev: RawEvent = { props: [] };
    let nested = 0;
    for (const line of block.split("\n")) {
      if (!line) continue;
      if (line.startsWith("BEGIN:")) { nested++; continue; }
      if (line.startsWith("END:")) { nested = Math.max(0, nested - 1); continue; }
      if (nested) continue;
      const p = parseLine(line);
      if (p) ev.props.push(p);
    }
    raws.push(ev);
  }

  const owner = ownerEmail?.trim().toLowerCase();
  const overrides = new Set<string>();
  const out: CalEvent[] = [];
  const singles: { uid: string; ev: CalEvent }[] = [];
  const series: { uid: string; base: Omit<CalEvent, "id" | "start" | "end">; start: Stamp; durMs: number; rrule: Record<string, string>; ex: Set<number> }[] = [];

  for (const r of raws) {
    const get = (n: string) => r.props.find((p) => p.name === n);
    const cancelled = (get("STATUS")?.value ?? "").toUpperCase() === "CANCELLED";
    const rid0 = get("RECURRENCE-ID");
    if (cancelled) {
      // A cancelled occurrence still has to remove its instance from the series.
      const ridStamp = rid0 && stamp(rid0.value, rid0.params, tz);
      if (ridStamp) overrides.add(`${get("UID")?.value ?? ""}|${ridStamp.at.getTime()}`);
      continue;
    }
    const ds = get("DTSTART");
    const start = ds && stamp(ds.value, ds.params, tz);
    if (!start) continue;
    const de = get("DTEND");
    const endStamp = de && stamp(de.value, de.params, tz);
    let durMs = endStamp ? endStamp.at.getTime() - start.at.getTime() : get("DURATION") ? duration(get("DURATION")!.value) : start.allDay ? 86400e3 : 0;
    if (durMs < 0) durMs = 0;
    const uid = get("UID")?.value ?? `${source}:${start.at.toISOString()}`;
    const declined = !!owner && r.props.some((p) => p.name === "ATTENDEE" && (p.params.PARTSTAT ?? "").toUpperCase() === "DECLINED"
      && p.value.replace(/^mailto:/i, "").trim().toLowerCase() === owner);
    const link = safeUrl(get("X-GOOGLE-CONFERENCE")?.value) ?? safeUrl(get("URL")?.value);
    const base = { source, title: unescape(get("SUMMARY")?.value ?? "") || "(no title)", allDay: start.allDay, declined, ...(link ? { link } : {}) };

    const rid = get("RECURRENCE-ID");
    if (rid) {
      const ridStamp = stamp(rid.value, rid.params, tz);
      if (ridStamp) overrides.add(`${uid}|${ridStamp.at.getTime()}`);
      singles.push({ uid, ev: { ...base, id: `${uid}@${start.at.toISOString()}`, start: start.at, end: new Date(start.at.getTime() + durMs) } });
      continue;
    }
    const rr = get("RRULE");
    if (!rr) {
      singles.push({ uid, ev: { ...base, id: `${uid}@${start.at.toISOString()}`, start: start.at, end: new Date(start.at.getTime() + durMs) } });
      continue;
    }
    const rrule: Record<string, string> = {};
    for (const kv of rr.value.split(";")) { const [k, v] = kv.split("="); if (k && v) rrule[k.toUpperCase()] = v.toUpperCase(); }
    const ex = new Set<number>();
    for (const p of r.props.filter((x) => x.name === "EXDATE")) {
      for (const v of p.value.split(",")) { const s = stamp(v, p.params, tz); if (s) ex.add(s.at.getTime()); }
    }
    series.push({ uid, base, start, durMs, rrule, ex });
  }

  const overlaps = (s: Date, e: Date, allDay: boolean) => s < range.end && (e > range.start || (!allDay && e.getTime() === s.getTime() && s >= range.start));

  for (const { ev } of singles) if (overlaps(ev.start, ev.end, ev.allDay)) out.push(ev);

  const lastDate = localParts(new Date(range.end.getTime() - 1), tz).date;
  const firstDay = dayNum(localParts(range.start, tz).date) - 1; // -1: an event from yesterday may run into the range
  for (const s of series) {
    const freq = s.rrule.FREQ;
    const interval = Math.max(1, parseInt(s.rrule.INTERVAL ?? "1", 10) || 1);
    const count = s.rrule.COUNT ? parseInt(s.rrule.COUNT, 10) : Infinity;
    const untilStamp = s.rrule.UNTIL ? stamp(s.rrule.UNTIL, {}, tz) : null;
    const until = untilStamp ? (untilStamp.allDay ? untilStamp.at.getTime() + 86400e3 - 1 : untilStamp.at.getTime()) : Infinity;
    const byday = (s.rrule.BYDAY ?? "").split(",").map((d) => WEEKDAY[d.replace(/^[+-]?\d+/, "")]).filter((d) => d !== undefined);
    const days = freq === "WEEKLY" && byday.length ? new Set(byday) : new Set([weekdayOf(s.start.date)]);
    const startDay = dayNum(s.start.date);
    const startWeek = Math.floor((startDay - ((weekdayOf(s.start.date) + 6) % 7)) / 7); // weeks start Monday
    const endDay = dayNum(lastDate) + 1; // +1: a UTC- or other-zone series can land on the next local day

    if (freq !== "DAILY" && freq !== "WEEKLY" && freq !== "MONTHLY" && freq !== "YEARLY") {
      const e = new Date(s.start.at.getTime() + s.durMs);
      if (!s.ex.has(s.start.at.getTime()) && overlaps(s.start.at, e, s.base.allDay)) out.push({ ...s.base, id: `${s.uid}@${s.start.at.toISOString()}`, start: s.start.at, end: e });
      continue;
    }
    const sy = +s.start.date.slice(0, 4), sm = +s.start.date.slice(5, 7), sd = +s.start.date.slice(8, 10);
    const rules = dayRules(s.rrule.BYDAY);
    const monthDays = nums(s.rrule.BYMONTHDAY);
    const months = nums(s.rrule.BYMONTH);
    const hit = (d: number, date: string): boolean => {
      if (freq === "DAILY") return (d - startDay) % interval === 0;
      if (freq === "WEEKLY") {
        const wk = Math.floor((d - ((weekdayOf(date) + 6) % 7)) / 7);
        return (wk - startWeek) % interval === 0 && days.has(weekdayOf(date));
      }
      const y = +date.slice(0, 4), m = +date.slice(5, 7), dd = +date.slice(8, 10);
      const dim = daysInMonth(y, m);
      const dayOk = () => monthDays.length ? monthDays.some((n) => (n > 0 ? n : dim + 1 + n) === dd) : true;
      if (freq === "MONTHLY") {
        if (((y - sy) * 12 + (m - sm)) % interval !== 0) return false;
        if (monthDays.length || rules.length) return dayOk() && (!rules.length || dayRuleHit(rules, date, "month"));
        return dd === sd;
      }
      // YEARLY
      if ((y - sy) % interval !== 0) return false;
      if (months.length && !months.includes(m)) return false;
      if (monthDays.length || rules.length) return dayOk() && (!rules.length || dayRuleHit(rules, date, months.length ? "month" : "year"));
      return m === (months.length ? m : sm) && dd === sd;
    };

    let n = 0;
    // COUNT needs every instance from the start; otherwise skip straight to the range.
    const from = count === Infinity ? Math.max(startDay, firstDay) : startDay;
    for (let d = from, steps = 0; d <= endDay && n < count && steps < MAX_STEPS; d++, steps++) {
      const date = new Date(d * 86400e3).toISOString().slice(0, 10);
      if (!hit(d, date)) continue;
      const at = s.base.allDay ? zonedToUtc(date, "00:00", tz) : zonedToUtc(date, s.start.time, s.start.tz);
      if (at.getTime() < s.start.at.getTime()) continue;
      if (at.getTime() > until) break;
      n++;
      if (s.ex.has(at.getTime()) || overrides.has(`${s.uid}|${at.getTime()}`)) continue;
      const end = new Date(at.getTime() + s.durMs);
      if (overlaps(at, end, s.base.allDay)) out.push({ ...s.base, id: `${s.uid}@${at.toISOString()}`, start: at, end });
    }
  }
  return out.sort((a, b) => a.start.getTime() - b.start.getTime());
}
