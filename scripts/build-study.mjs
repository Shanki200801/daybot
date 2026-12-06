#!/usr/bin/env node
// Builds src/modules/study/lessons.gen.ts from content/study/*.md.
//   npm run build:study              write the file
//   node scripts/build-study.mjs --check   exit 1 if the file is out of date
//   --src <dir> --out <file>         other paths (tests, fixtures)
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { buildLessons, renderModule } from "./study-lib.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const args = process.argv.slice(2);
const opt = (name, def) => {
  const i = args.indexOf(name);
  return i >= 0 && args[i + 1] ? resolve(args[i + 1]) : def;
};
const src = opt("--src", join(root, "content/study"));
const out = opt("--out", join(root, "src/modules/study/lessons.gen.ts"));

let code;
try {
  const files = readdirSync(src).filter((f) => f.endsWith(".md")).sort()
    .map((name) => ({ name, text: readFileSync(join(src, name), "utf8") }));
  code = renderModule(buildLessons(files));
} catch (err) {
  console.error(`build-study: ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
}

if (args.includes("--check")) {
  let current = "";
  try { current = readFileSync(out, "utf8"); } catch { /* missing */ }
  if (current !== code) {
    console.error(`build-study: ${out} is out of date; run npm run build:study`);
    process.exit(1);
  }
  console.log("build-study: up to date");
} else {
  writeFileSync(out, code);
  const n = (code.match(/^ {4}"id": /gm) ?? []).length;
  console.log(`build-study: ${n} lesson${n === 1 ? "" : "s"} → ${out}`);
}
