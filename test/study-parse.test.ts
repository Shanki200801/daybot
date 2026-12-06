import { describe, expect, it } from "vitest";
import { buildLessons, parseLesson, renderModule } from "../scripts/study-lib.mjs";
import { fixtureFiles } from "./study-fixtures";

const lesson = (front: string, body = "## The idea\n\nx\n\n## Answer\n\ny\n") => `---\n${front}\n---\n\n${body}`;
const FRONT = [
  "id: dsa-02",
  "track: dsa",
  "title: Two pointers",
  "summary: Walk from both ends.",
  "question: When do two pointers beat a hash map?",
  "read: Two pointers | https://example.com/tp",
].join("\n");
const without = (key: string) => FRONT.split("\n").filter((l) => !l.startsWith(`${key}:`)).join("\n");

describe("study parser", () => {
  it("parses frontmatter, repeated read lines, the body and the answer", () => {
    const l = parseLesson("dsa-02.md", lesson(`${FRONT}\nread: Second | http://example.com/b`));
    expect(l).toEqual({
      id: "dsa-02", track: "dsa", num: 2, title: "Two pointers", summary: "Walk from both ends.",
      question: "When do two pointers beat a hash map?",
      reads: [{ title: "Two pointers", url: "https://example.com/tp" }, { title: "Second", url: "http://example.com/b" }],
      body: "## The idea\n\nx", answer: "y",
    });
  });

  it("strips a trailing comment from track", () => {
    const f = fixtureFiles().find((x) => x.name === "sd-01.md")!;
    expect(parseLesson(f.name, f.text).track).toBe("design");
  });

  it("reads are optional", () => {
    expect(parseLesson("dsa-02.md", lesson(without("read"))).reads).toEqual([]);
  });

  for (const key of ["id", "track", "title", "summary", "question"]) {
    it(`fails on a missing ${key}`, () => {
      expect(() => parseLesson("dsa-02.md", lesson(without(key)))).toThrow(new RegExp(`dsa-02\\.md: .*${key}`));
    });
  }

  it("fails without frontmatter", () => {
    expect(() => parseLesson("dsa-02.md", "## Answer\n\nx")).toThrow(/dsa-02\.md: .*frontmatter/);
  });

  it("fails on an unknown track", () => {
    expect(() => parseLesson("dsa-02.md", lesson(FRONT.replace("track: dsa", "track: algos")))).toThrow(/unknown track "algos"/);
  });

  it("fails on an unknown or repeated key", () => {
    expect(() => parseLesson("dsa-02.md", lesson(`${FRONT}\nminutes: 5`))).toThrow(/unknown key "minutes"/);
    expect(() => parseLesson("dsa-02.md", lesson(`${FRONT}\ntitle: Again`))).toThrow(/"title" more than once/);
  });

  it("fails on a bad read line", () => {
    for (const bad of ["read: no separator", "read: Title | not-a-url", "read: Title | javascript:alert(1)", "read:  | https://example.com"]) {
      expect(() => parseLesson("dsa-02.md", lesson(`${FRONT}\n${bad}`)), bad).toThrow(/bad read: line/);
    }
  });

  it("fails when ## Answer is missing, not last or empty", () => {
    expect(() => parseLesson("dsa-02.md", lesson(FRONT, "## The idea\n\nx\n"))).toThrow(/## Answer/);
    expect(() => parseLesson("dsa-02.md", lesson(FRONT, "## Answer\n\ny\n\n## More\n\nz\n"))).toThrow(/## Answer.*last/);
    expect(() => parseLesson("dsa-02.md", lesson(FRONT, "## The idea\n\nx\n\n## Answer\n\n"))).toThrow(/## Answer.*empty/);
  });

  it("ignores headings inside fenced code and allows ### inside the answer", () => {
    const body = "## The idea\n\n```md\n## Answer\n```\n\n## Answer\n\n### Why\n\ny\n";
    expect(parseLesson("dsa-02.md", lesson(FRONT, body)).answer).toBe("### Why\n\ny");
  });

  it("fails when the id doesn't match the file name, its track, or the id format", () => {
    expect(() => parseLesson("dsa-03.md", lesson(FRONT))).toThrow(/file name/);
    expect(() => parseLesson("sd-02.md", lesson(FRONT.replace("dsa-02", "sd-02")))).toThrow(/prefix "dsa-"/);
    expect(() => parseLesson("dsa-x.md", lesson(FRONT.replace("dsa-02", "dsa-x")))).toThrow(/id "dsa-x"/);
  });

  it("fails on a multi-line value", () => {
    expect(() => parseLesson("dsa-02.md", lesson(FRONT.replace("Walk from both ends.", "Walk\n  from both ends.")))).toThrow(/dsa-02\.md/);
  });

  it("builds lessons in track order (dsa, design, read), then by number", () => {
    const ids = buildLessons([
      ...fixtureFiles(),
      { name: "dsa-10.md", text: lesson(FRONT.replace("dsa-02", "dsa-10")) },
      { name: "dsa-02.md", text: lesson(FRONT) },
    ]).map((l) => l.id);
    expect(ids).toEqual(["dsa-01", "dsa-02", "dsa-10", "sd-01", "read-01"]);
  });

  it("fails on a duplicate id", () => {
    const f = { name: "dsa-02.md", text: lesson(FRONT) };
    expect(() => buildLessons([f, { ...f }])).toThrow(/duplicate id "dsa-02"/);
    expect(() => buildLessons([f, { name: "dsa-2.md", text: lesson(FRONT.replace("dsa-02", "dsa-2")) }])).toThrow(/duplicate/);
  });

  it("handles zero lessons", () => {
    expect(buildLessons([])).toEqual([]);
    expect(renderModule([])).toContain("export const LESSONS: readonly Lesson[] = [];");
  });

  it("renders a deterministic module", () => {
    const a = renderModule(buildLessons(fixtureFiles()));
    expect(a).toBe(renderModule(buildLessons([...fixtureFiles()].reverse())));
    expect(a).toMatch(/^\/\/ Generated by scripts\/build-study\.mjs/);
    expect(a).toContain('"id": "sd-01"');
  });
});
