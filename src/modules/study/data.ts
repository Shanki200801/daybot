import type { Lesson, Track } from "./types";

export type Status = "sent" | "got" | "again";
export interface Progress { id: string; sentAt: number; sentDate: string; status: Status; due: string | null }

export const TRACK_LABEL: Record<Track, string> = { dsa: "DSA", design: "System design", read: "Long read" };
/** Days until a lesson marked "Again" is due. */
export const AGAIN_DAYS = 3;

/** Every delivered lesson, keyed by id, in delivery order. */
export async function loadProgress(db: D1Database): Promise<Map<string, Progress>> {
  const { results } = await db.prepare("SELECT id, sent_at, sent_date, status, due FROM study ORDER BY sent_at, rowid")
    .all<{ id: string; sent_at: number; sent_date: string; status: Status; due: string | null }>();
  return new Map(results.map((r) => [r.id, { id: r.id, sentAt: r.sent_at, sentDate: r.sent_date, status: r.status, due: r.due }]));
}

/** Records a delivery. A lesson already marked keeps its row. */
export async function markSent(db: D1Database, id: string, now: Date, today: string): Promise<void> {
  await db.prepare("INSERT INTO study (id, sent_at, sent_date, status) VALUES (?, ?, ?, 'sent') ON CONFLICT(id) DO NOTHING")
    .bind(id, now.getTime(), today).run();
}

/** Got it / Again. A lesson that was never sent (read ahead on the web) counts as delivered from now. */
export async function setStatus(db: D1Database, id: string, status: "got" | "again", due: string | null, now: Date, today: string): Promise<void> {
  await db.prepare(`INSERT INTO study (id, sent_at, sent_date, status, due) VALUES (?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET status = excluded.status, due = excluded.due`)
    .bind(id, now.getTime(), today, status, due).run();
}

/** A review is shown once: after a message includes it, it goes back to plain "sent" until Again is tapped again. */
export async function clearReviews(db: D1Database, ids: readonly string[]): Promise<void> {
  if (!ids.length) return;
  await db.prepare(`UPDATE study SET status = 'sent', due = NULL WHERE status = 'again' AND id IN (${ids.map(() => "?").join(", ")})`)
    .bind(...ids).run();
}

const nextUnsent = (lessons: readonly Lesson[], done: Map<string, Progress>, track: Track): Lesson | undefined =>
  lessons.filter((l) => l.track === track && !done.has(l.id)).sort((a, b) => a.num - b.num)[0];

/**
 * Today's lesson. Weekends: the next read lesson. Otherwise (and for /study on any day): the next
 * lesson from whichever of dsa/design was sent less recently. An empty track falls back to any other.
 */
export function pickLesson(lessons: readonly Lesson[], done: Map<string, Progress>, weekend: boolean): Lesson | null {
  const track = new Map(lessons.map((l) => [l.id, l.track]));
  const last = (t: Track) => Math.max(-1, ...[...done.values()].filter((p) => track.get(p.id) === t).map((p) => p.sentAt));
  const pair: Track[] = last("dsa") <= last("design") ? ["dsa", "design"] : ["design", "dsa"];
  const order: Track[] = weekend ? ["read", ...pair] : [...pair, "read"];
  for (const t of order) {
    const l = nextUnsent(lessons, done, t);
    if (l) return l;
  }
  return null;
}

/** Lessons marked "Again" whose review date has come (overdue ones too), oldest due first. */
export function dueReviews(lessons: readonly Lesson[], done: Map<string, Progress>, today: string): Lesson[] {
  const byId = new Map(lessons.map((l) => [l.id, l]));
  return [...done.values()]
    .filter((p) => p.status === "again" && p.due !== null && p.due <= today && byId.has(p.id))
    .sort((a, b) => (a.due! < b.due! ? -1 : a.due! > b.due! ? 1 : 0))
    .map((p) => byId.get(p.id)!);
}
