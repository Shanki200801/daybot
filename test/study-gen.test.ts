import { describe, expect, it } from "vitest";
import { buildLessons, renderModule } from "../scripts/study-lib.mjs";
import generated from "../src/modules/study/lessons.gen.ts?raw";
import { LESSONS } from "../src/modules/study/lessons.gen";

// Inlined by Vite when the test is bundled, so it always reflects the working tree.
const content = import.meta.glob("../content/study/*.md", { query: "?raw", import: "default", eager: true }) as Record<string, string>;
const files = Object.entries(content).map(([path, text]) => ({ name: path.split("/").pop()!, text }));

describe("lessons.gen.ts", () => {
  it("is up to date with content/study (run `npm run build:study` if this fails)", () => {
    expect(generated).toBe(renderModule(buildLessons(files)));
  });

  it("exports what it was generated from", () => {
    expect(LESSONS.map((l) => l.id)).toEqual(buildLessons(files).map((l) => l.id));
  });
});
