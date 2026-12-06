import { buildLessons } from "../scripts/study-lib.mjs";
import type { Lesson } from "../src/modules/study/types";

/** Vite inlines these at build time: the Workers pool has no file system. */
const raw = import.meta.glob("./fixtures/study/*.md", { query: "?raw", import: "default", eager: true }) as Record<string, string>;

export const fixtureFiles = (): { name: string; text: string }[] =>
  Object.entries(raw).map(([path, text]) => ({ name: path.split("/").pop()!, text }));

/** dsa-01, sd-01, read-01, parsed by the real generator code. */
export const fixtureLessons = (): readonly Lesson[] => buildLessons(fixtureFiles());
