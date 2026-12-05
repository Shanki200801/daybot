/** Timezone helpers. Dates are "YYYY-MM-DD" strings in the owner's zone; instants are Date. */

const fmtCache = new Map<string, Intl.DateTimeFormat>();

function fmt(tz: string): Intl.DateTimeFormat {
  let f = fmtCache.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat("en-US", {
      timeZone: tz, hourCycle: "h23", weekday: "short",
      year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit",
    });
    fmtCache.set(tz, f);
  }
  return f;
}

const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

function parts(d: Date, tz: string) {
  const o: Record<string, string> = {};
  for (const p of fmt(tz).formatToParts(d)) o[p.type] = p.value;
  return o;
}

export function localParts(d: Date, tz: string): { date: string; time: string; weekday: number } {
  const o = parts(d, tz);
  return { date: `${o.year}-${o.month}-${o.day}`, time: `${o.hour}:${o.minute}`, weekday: WEEKDAYS.indexOf(o.weekday) };
}

/** Offset (local - UTC) in ms of `tz` at instant `d`. */
function offsetMs(d: Date, tz: string): number {
  const o = parts(d, tz);
  const asUtc = Date.UTC(+o.year, +o.month - 1, +o.day, +o.hour, +o.minute, +o.second);
  return asUtc - Math.floor(d.getTime() / 1000) * 1000;
}

/** UTC instant of wall-clock `date` + `time` ("HH:MM" or "HH:MM:SS") in `tz`. */
export function zonedToUtc(date: string, time: string, tz: string): Date {
  const [y, m, d] = date.split("-").map(Number);
  const [hh = 0, mi = 0, ss = 0] = time.split(":").map(Number);
  const guess = Date.UTC(y, m - 1, d, hh, mi, ss);
  // Two passes settle the offset even across a DST change.
  let t = guess - offsetMs(new Date(guess), tz);
  t = guess - offsetMs(new Date(t), tz);
  return new Date(t);
}

function localMidnight(date: string, tz: string): Date {
  return zonedToUtc(date, "00:00", tz);
}

export function localDayRange(date: string, tz: string): { start: Date; end: Date } {
  return { start: localMidnight(date, tz), end: localMidnight(addDays(date, 1), tz) };
}

export function addDays(date: string, n: number): string {
  const [y, m, d] = date.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10);
}

export function daysBetween(a: string, b: string): number {
  const t = (s: string) => { const [y, m, d] = s.split("-").map(Number); return Date.UTC(y, m - 1, d); };
  return Math.round((t(b) - t(a)) / 86400e3);
}
