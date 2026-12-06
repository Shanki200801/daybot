export type Track = "dsa" | "design" | "read";

export interface Lesson {
  id: string;
  track: Track;
  /** Order within the track, high-yield first. */
  num: number;
  title: string;
  summary: string;
  question: string;
  reads: { title: string; url: string }[];
  /** Markdown before `## Answer`. */
  body: string;
  /** Markdown of the `## Answer` section. */
  answer: string;
}
