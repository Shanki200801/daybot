/**
 * Safe markdown subset, copied from board's renderer and extended for lessons (## / ### headings,
 * fenced code, ordered lists). Escape first: every rule works on already-escaped text, and fenced
 * code is escaped and set aside before any other rule sees it. Links are http(s) only.
 */
import { esc } from "./html";

const NUL = "\u0000";
const MAX_INPUT = 60000;

function unesc(s: string): string {
  return s.replace(/&(lt|gt|quot|#39|amp);/g, (_, e: string) => ({ lt: "<", gt: ">", quot: '"', "#39": "'", amp: "&" })[e]!);
}

function safeHttp(escapedUrl: string): boolean {
  try {
    const p = new URL(unesc(escapedUrl)).protocol;
    return p === "http:" || p === "https:";
  } catch {
    return false;
  }
}

function emphasis(s: string): string {
  return s.replace(/\*\*([^*\n]{1,500})\*\*/g, "<strong>$1</strong>").replace(/\*([^*\n]{1,500})\*/g, "<em>$1</em>");
}

/** Replaces each fenced block of the raw text with a block placeholder on its own paragraph. */
function fences(s: string, hold: (html: string) => string): string {
  const out: string[] = [];
  let open: string | null = null;
  let lang = "";
  let buf: string[] = [];
  const close = () => {
    const cls = lang ? ` class="language-${lang}"` : "";
    out.push("", `${NUL}b${hold(`<pre><code${cls}>${esc(buf.join("\n"))}</code></pre>`).slice(1)}`, "");
    open = null;
  };
  for (const l of s.split("\n")) {
    if (open === null) {
      const m = /^(```|~~~)(.*)$/.exec(l);
      if (!m) { out.push(l); continue; }
      open = m[1]!;
      const info = m[2]!.trim().split(/\s+/)[0] ?? "";
      lang = /^[A-Za-z0-9_+-]{1,20}$/.test(info) ? info : "";
      buf = [];
    } else if (l.startsWith(open) && l.slice(open.length).trim() === "") close();
    else buf.push(l);
  }
  if (open !== null) close();
  return out.join("\n");
}

export function renderMarkdown(src: string): string {
  if (!src) return "";
  const stash: string[] = [];
  const hold = (html: string): string => `${NUL}${stash.push(html) - 1}${NUL}`;
  const raw = src.slice(0, MAX_INPUT).replace(/\u0000/g, "").replace(/\r\n?/g, "\n");
  let t = esc(fences(raw, hold));

  t = t.replace(/`([^`\n]{1,500})`/g, (_, c: string) => hold(`<code>${c}</code>`));
  t = t.replace(/\[([^\]\n]{1,200})\]\(([^)\s]{1,2000})\)/g, (_, text: string, url: string) =>
    !url.includes(NUL) && safeHttp(url)
      ? hold(`<a href="${url}" rel="noopener noreferrer" target="_blank">${emphasis(text)}</a>`)
      : text,
  );
  t = t.replace(/^[ \t]*\* /gm, "- ");
  t = emphasis(t);

  const out: string[] = [];
  for (const block of t.split(/\n{2,}/)) {
    const lines = block.split("\n").filter((l) => l.trim() !== "");
    let para: string[] = [];
    let list: { tag: "ul" | "ol"; items: string[] } | null = null;
    const flush = () => {
      if (para.length) out.push(`<p>${para.join("<br>")}</p>`);
      if (list) out.push(`<${list.tag}>${list.items.map((i) => `<li>${i}</li>`).join("")}</${list.tag}>`);
      para = [];
      list = null;
    };
    for (const l of lines) {
      const blk = new RegExp(`^${NUL}b\\d+${NUL}$`).test(l);
      const h = /^(#{2,3}) (.+)$/.exec(l);
      const item = /^[ \t]*- (.*)$/.exec(l) ?? /^[ \t]*\d{1,9}\. (.*)$/.exec(l);
      if (blk || h) {
        flush();
        out.push(blk ? l : `<h${h![1]!.length}>${h![2]!.trim()}</h${h![1]!.length}>`);
      } else if (item) {
        const tag = /^[ \t]*- /.test(l) ? "ul" : "ol";
        if (para.length || (list && (list as { tag: string }).tag !== tag)) flush();
        list ??= { tag, items: [] };
        list.items.push(item[1]!);
      } else {
        if (list) flush();
        para.push(l);
      }
    }
    flush();
  }
  const ph = new RegExp(`${NUL}b?(\\d+)${NUL}`, "g");
  const resolve = (s: string): string => s.replace(ph, (_, i: string) => resolve(stash[Number(i)]!));
  return resolve(out.join(""));
}
