/**
 * Study pages. GET /study and /study/<id> are public and read-only: a visitor sees a library and the lessons.
 * The owner (a valid owner session) also gets progress, delivery dates and the Got it / Again forms; POST is owner-only.
 */
import { requireOwner } from "../auth/google";
import { buildCtx } from "../core/ctx";
import { safeUrl } from "../core/send";
import type { Deps, Env } from "../env";
import { TRACK_LABEL, dueReviews, loadProgress, type Progress } from "../modules/study/data";
import { dayLabel, lessonPath, markLesson } from "../modules/study/index";
import { LESSONS } from "../modules/study/lessons.gen";
import type { Lesson, Track } from "../modules/study/types";
import { csrfField, csrfOk } from "./csrf";
import { esc, page } from "./html";
import { renderMarkdown } from "./md";

/** Nothing but this page's own inline styles and forms posting back to it. */
const HEADERS = {
  "content-security-policy": "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'",
  "cache-control": "no-store",
};

const CSS = `
body{margin:1rem auto 3rem}@media (min-width:600px){body{margin:2rem auto 4rem}}
a{text-underline-offset:2px;text-decoration-thickness:1px}
nav.top{justify-content:space-between;font-size:.95rem}
h1{line-height:1.25;margin:.25rem 0 .5rem}
.kicker{color:var(--muted);font-size:.8rem;letter-spacing:.04em;text-transform:uppercase;margin:1.5rem 0 0}
.summary{font-size:1.05rem;color:var(--muted);margin:.25rem 0 1.5rem}
article{line-height:1.65}article h2{font-size:1.2rem;margin:2rem 0 .5rem}article h3{font-size:1.05rem;margin:1.5rem 0 .4rem}
article li{margin:.25rem 0}
pre{background:var(--card);border:1px solid var(--line);border-radius:.5rem;padding:.75rem;overflow-x:auto;font-size:.85rem;line-height:1.45}
pre code{background:none;padding:0}
details{margin-top:.75rem}details summary{cursor:pointer;color:var(--accent)}details[open] summary{margin-bottom:.5rem}
section>h2{font-size:1.05rem;margin:2rem 0 .5rem}
h3.group{font-size:.8rem;color:var(--muted);font-weight:600;letter-spacing:.04em;text-transform:uppercase;margin:1.25rem 0 .25rem}
ul.lessons{list-style:none;padding:0;margin:0}
ul.lessons li{display:flex;gap:.75rem;align-items:baseline;justify-content:space-between;padding:.6rem 0;border-bottom:1px solid var(--line)}
.track{display:block;color:var(--muted);font-size:.75rem}
.badge{font-size:.75rem;padding:.05rem .5rem;border-radius:999px;border:1px solid var(--line);color:var(--muted);white-space:nowrap}
.badge.got{color:#1a7f37;border-color:currentColor}.badge.again{color:#b35900;border-color:currentColor}
@media (prefers-color-scheme:dark){.badge.got{color:#57d17a}.badge.again{color:#f0a35e}}
form.actions{display:flex;gap:.5rem;flex-wrap:wrap;margin:1.5rem 0}form.actions button{flex:1 1 auto}
.pager{display:flex;justify-content:space-between;gap:1rem;margin:2rem 0 0;font-size:.9rem}.pager a:last-child{text-align:right;margin-left:auto}
`;

/** Library headings: longer than the one-word labels used in chat. */
const LIBRARY_HEADING: Record<Track, string> = { dsa: "Data structures & patterns", design: "System design", read: "Long reads" };

const TRACKS: Track[] = ["dsa", "design", "read"];

function badge(p: Progress | undefined): string {
  if (!p) return "";
  if (p.status === "got") return `<span class="badge got">✅ Got it</span>`;
  if (p.status === "again") return `<span class="badge again">🔁 Again${p.due ? ` on ${esc(dayLabel(p.due))}` : ""}</span>`;
  return `<span class="badge">Sent</span>`;
}

function item(l: Lesson, p: Progress | undefined): string {
  return `<li><a href="${lessonPath(l.id)}"><span class="track">${esc(TRACK_LABEL[l.track])}</span>${esc(l.title)}</a>${badge(p)}</li>`;
}

const readLinks = (l: Lesson): string[] => l.reads.map((r) => {
  const u = safeUrl(r.url);
  return `<li>${u ? `<a href="${esc(u)}" rel="noopener noreferrer" target="_blank">${esc(r.title)}</a>` : esc(r.title)}</li>`;
});

const notFound = () => page("daybot study", `<nav class="top"><a href="/study">← All lessons</a></nav><h1>Not found</h1><p class="muted">There's no lesson here.</p>`, 404, HEADERS, CSS);

const LIBRARY_BLURB = "A pack of short interview-prep lessons: data structures and patterns, system design and long reads.";

/** Link-preview tags. Every value is escaped; the lesson summary is the description. */
function metaTags(title: string, description: string, type: "website" | "article"): string {
  const t = esc(title), d = esc(description);
  return `<meta name="description" content="${d}"><meta property="og:title" content="${t}"><meta property="og:description" content="${d}"><meta property="og:type" content="${type}">`;
}

const SIGN_IN = `<a href="/login">Sign in</a>`;

export async function handleStudy(req: Request, env: Env, deps: Deps, lessons: readonly Lesson[] = LESSONS): Promise<Response> {
  const gate = await requireOwner(req, env, deps);
  const owner = !(gate instanceof Response);
  const path = new URL(req.url).pathname;
  const read = req.method === "GET" || req.method === "HEAD";
  // Everything that changes state stays owner-only: a visitor is sent to sign in.
  if (!read && !owner) return gate as Response;

  if (path === "/study" || path === "/study/") {
    if (!read) return new Response("Method not allowed", { status: 405, headers: { allow: "GET" } });
    return owner ? archive(env, deps, lessons) : library(lessons);
  }

  const m = /^\/study\/([^/]+)$/.exec(path);
  let id = "";
  try { id = m ? decodeURIComponent(m[1]!) : ""; } catch { /* malformed escape */ }
  const lesson = lessons.find((l) => l.id === id);
  if (!lesson) return notFound();

  if (read) return owner ? lessonPage(req, env, deps, lessons, lesson) : publicLesson(lessons, lesson);
  if (req.method !== "POST") return new Response("Method not allowed", { status: 405, headers: { allow: "GET, POST" } });

  const form = await req.formData();
  if (!(await csrfOk(env, req, String(form.get("csrf") ?? "")))) {
    return page("daybot study", `<p>Form expired. <a href="${lessonPath(lesson.id)}">Reload the lesson</a> and try again.</p>`, 403, HEADERS, CSS);
  }
  const what = String(form.get("do") ?? "");
  if (what !== "got" && what !== "again") return page("daybot study", "<p>Unknown action.</p>", 400, HEADERS, CSS);
  const ctx = await buildCtx(env, deps);
  await markLesson(ctx, lessons, lesson.id, what);
  return new Response(null, { status: 303, headers: { location: lessonPath(lesson.id) } });
}

async function archive(env: Env, deps: Deps, lessons: readonly Lesson[]): Promise<Response> {
  const nav = `<nav class="top"><span></span><a href="/setup">Setup</a></nav><h1>Study</h1>`;
  if (!lessons.length) return page("daybot study", `${nav}<p class="muted">No lessons yet.</p>`, 200, HEADERS, CSS);

  const ctx = await buildCtx(env, deps);
  const done = await loadProgress(env.DB);
  const byId = new Map(lessons.map((l) => [l.id, l]));
  const delivered = [...done.values()].filter((p) => byId.has(p.id));
  const parts = [nav, `<p class="muted">${delivered.length} of ${lessons.length} lessons delivered.</p>`];

  const due = dueReviews(lessons, done, ctx.local.date);
  if (due.length) parts.push(`<section><h2>Due for review</h2><ul class="lessons">${due.map((l) => item(l, done.get(l.id))).join("")}</ul></section>`);

  // Newest first, grouped by the local date each lesson was delivered.
  const groups = new Map<string, Progress[]>();
  for (const p of [...delivered].reverse()) groups.set(p.sentDate, [...(groups.get(p.sentDate) ?? []), p]);
  const dates = [...groups.keys()].sort().reverse();
  parts.push(`<section><h2>Delivered</h2>${dates.length
    ? dates.map((d) => `<h3 class="group">${esc(dayLabel(d))}</h3><ul class="lessons">${groups.get(d)!.map((p) => item(byId.get(p.id)!, p)).join("")}</ul>`).join("")
    : `<p class="muted">Nothing yet. The first lesson arrives with the morning send, or send /study.</p>`}</section>`);

  const coming = TRACKS.map((t) => [t, lessons.filter((l) => l.track === t && !done.has(l.id)).sort((a, b) => a.num - b.num)] as const).filter(([, ls]) => ls.length);
  if (coming.length) {
    parts.push(`<section><h2>Coming up</h2>${coming.map(([t, ls]) =>
      `<h3 class="group">${esc(TRACK_LABEL[t])}</h3><ul class="lessons">${ls.map((l) => item(l, undefined)).join("")}</ul>`).join("")}</section>`);
  }
  return page("daybot study", parts.join("\n"), 200, HEADERS, CSS);
}

async function lessonPage(req: Request, env: Env, deps: Deps, lessons: readonly Lesson[], l: Lesson): Promise<Response> {
  const done = await loadProgress(env.DB);
  const p = done.get(l.id);
  // Delivery order: what was delivered, then what's still to come in pack order.
  const order = [...[...done.keys()].filter((id) => lessons.some((x) => x.id === id)), ...lessons.filter((x) => !done.has(x.id)).map((x) => x.id)];
  const at = order.indexOf(l.id);
  const link = (id: string | undefined, rel: "prev" | "next") => {
    const x = id ? lessons.find((y) => y.id === id) : undefined;
    return x ? `<a rel="${rel}" href="${lessonPath(x.id)}">${rel === "prev" ? "← " : ""}${esc(x.title)}${rel === "next" ? " →" : ""}</a>` : "<span></span>";
  };

  const reads = readLinks(l);
  const status = p ? `Delivered ${esc(dayLabel(p.sentDate))} ${badge(p)}` : "Not delivered yet";

  const body = [
    `<nav class="top"><a href="/study">← All lessons</a><a href="/setup">Setup</a></nav>`,
    `<p class="kicker">${esc(TRACK_LABEL[l.track])} · ${l.num}</p>`,
    `<h1>${esc(l.title)}</h1>`,
    `<p class="muted">${status}</p>`,
    `<p class="summary">${esc(l.summary)}</p>`,
    `<article>${renderMarkdown(l.body)}</article>`,
    `<section class="card"><h2>❓ Recall</h2><p>${esc(l.question)}</p><details><summary>Show the answer</summary><article>${renderMarkdown(l.answer)}</article></details></section>`,
    reads.length ? `<section><h2>Deep reads</h2><ul>${reads.join("")}</ul></section>` : "",
    `<form method="post" class="actions">${await csrfField(env, req)}<button name="do" value="got" class="primary">✅ Got it</button><button name="do" value="again">🔁 Again in 3 days</button></form>`,
    `<nav class="pager">${link(order[at - 1], "prev")}${link(order[at + 1], "next")}</nav>`,
  ];
  return page(`${l.title} · daybot study`, body.join("\n"), 200, HEADERS, CSS);
}

/** The visitor's index: every lesson, grouped by track in pack order. Nothing about delivery or progress. */
function library(lessons: readonly Lesson[]): Response {
  const nav = `<nav class="top"><span></span>${SIGN_IN}</nav><h1>Study</h1>`;
  const groups = TRACKS.map((t) => [t, lessons.filter((l) => l.track === t)] as const).filter(([, ls]) => ls.length);
  const body = groups.length
    ? groups.map(([t, ls]) => `<section><h2>${esc(LIBRARY_HEADING[t])}</h2><ul class="lessons">${ls.map((l) =>
        `<li><a href="${lessonPath(l.id)}">${esc(l.title)}<span class="track">${esc(l.summary)}</span></a></li>`).join("")}</ul></section>`).join("\n")
    : `<p class="muted">No lessons yet.</p>`;
  return page("daybot study", `${nav}\n${body}`, 200, HEADERS, CSS, metaTags("daybot study", LIBRARY_BLURB, "website"));
}

/** The visitor's lesson: the lesson, the question with its answer, the deep reads, prev/next within the track. */
function publicLesson(lessons: readonly Lesson[], l: Lesson): Response {
  const track = lessons.filter((x) => x.track === l.track);
  const at = track.findIndex((x) => x.id === l.id);
  const link = (x: Lesson | undefined, rel: "prev" | "next") =>
    x ? `<a rel="${rel}" href="${lessonPath(x.id)}">${rel === "prev" ? "← " : ""}${esc(x.title)}${rel === "next" ? " →" : ""}</a>` : "<span></span>";
  const reads = readLinks(l);
  const body = [
    `<nav class="top"><a href="/study">← All lessons</a>${SIGN_IN}</nav>`,
    `<p class="kicker">${esc(TRACK_LABEL[l.track])} · ${l.num}</p>`,
    `<h1>${esc(l.title)}</h1>`,
    `<p class="summary">${esc(l.summary)}</p>`,
    `<article>${renderMarkdown(l.body)}</article>`,
    `<section class="card"><h2>❓ Recall</h2><p>${esc(l.question)}</p><details><summary>Show the answer</summary><article>${renderMarkdown(l.answer)}</article></details></section>`,
    reads.length ? `<section><h2>Deep reads</h2><ul>${reads.join("")}</ul></section>` : "",
    `<nav class="pager">${link(track[at - 1], "prev")}${link(track[at + 1], "next")}</nav>`,
  ];
  return page(`${l.title} · daybot study`, body.join("\n"), 200, HEADERS, CSS, metaTags(`${l.title} · daybot study`, l.summary, "article"));
}
