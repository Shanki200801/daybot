import type { Ctx, Module, Section } from "../core/module";
import { addDays, localDayRange } from "../core/time";
import type { Deps } from "../env";

export interface Activity {
  pushes: { repo: string; pushes: number; branch: string }[];
  prsOpened: string[];
  prsMerged: string[];
  reviews: string[];
  issues: string[];
  comments: number;
  repos: string[];
  /** "repo: first line of the commit message", own commits on pushed branches (for the AI line only). */
  commits: string[];
}

/** 401/403 from GitHub: the token is wrong, expired or lacks access. */
export class GitHubAuthError extends Error {}
/** 403/429 with the rate limit exhausted. */
export class GitHubRateLimitError extends Error {}

const PER_PAGE = 100;
const MAX_PAGES = 3;
/** PR title lookups per account; Workers' free plan allows 50 subrequests per invocation in total. */
const MAX_TITLES = 3;
/** Commit-list lookups per account (one per pushed repo/branch) and messages per lookup. No diffs: small bodies. */
const MAX_COMMIT_LOOKUPS = 3;
const COMMITS_PER_LOOKUP = 5;

interface GhEvent { type: string; created_at: string; repo?: { name?: string }; payload?: any }

/**
 * Yesterday's activity from the Events API. Events arrive unordered, PushEvent no longer carries
 * commits (so we count pushes, and read commit messages from the small commits-list API)
 * and PR payloads may lack titles (looked up within a small budget).
 */
export async function fetchActivity(deps: Deps, login: string, token: string, range: { start: Date; end: Date }): Promise<Activity> {
  const headers = {
    ...(token ? { authorization: `Bearer ${token}` } : {}),
    "user-agent": "daybot",
    accept: "application/vnd.github+json",
    "x-github-api-version": "2022-11-28",
  };
  const get = async (url: string) => {
    const res = await deps.fetch(url, { headers, signal: AbortSignal.timeout(8000) });
    if (res.status === 429 || (res.status === 403 && (res.headers.get("x-ratelimit-remaining") === "0" || res.headers.has("retry-after")))) throw new GitHubRateLimitError(`github ${login}: rate limited`);
    if (res.status === 401 || res.status === 403) throw new GitHubAuthError(`github ${login}: HTTP ${res.status}`);
    return res;
  };
  const soft = async (url: string): Promise<any> => {
    try { const r = await deps.fetch(url, { headers, signal: AbortSignal.timeout(8000) }); return r.ok ? await r.json() : null; } catch { return null; }
  };

  const inRange: GhEvent[] = [];
  for (let page = 1; page <= MAX_PAGES; page++) {
    const res = await get(`https://api.github.com/users/${encodeURIComponent(login)}/events?per_page=${PER_PAGE}&page=${page}`);
    if (!res.ok) throw new Error(`github ${login}: HTTP ${res.status}`);
    const events = (await res.json()) as GhEvent[];
    if (!Array.isArray(events)) break;
    let recent = false;
    for (const ev of events) {
      const t = Date.parse(ev.created_at);
      if (t >= range.start.getTime()) recent = true;
      if (t >= range.start.getTime() && t < range.end.getTime()) inRange.push(ev);
    }
    if (events.length < PER_PAGE || !recent) break;
  }
  inRange.sort((x, y) => Date.parse(x.created_at) - Date.parse(y.created_at));

  const a: Activity = { pushes: [], prsOpened: [], prsMerged: [], reviews: [], issues: [], comments: 0, repos: [], commits: [] };
  const repos = new Set<string>();
  let titles = 0;
  const heads = new Map<string, string>(); // "repo|branch" -> latest pushed head sha
  const titleCache = new Map<string, string>();
  const label = async (repo: string, pr: any, n: unknown): Promise<string> => {
    const num = pr?.number ?? n ?? "?";
    const short = `${repo.split("/")[1] ?? repo}#${num}`;
    let title: string | undefined = typeof pr?.title === "string" ? (pr.title as string) : titleCache.get(short);
    if (title === undefined && typeof num === "number" && titles < MAX_TITLES) {
      titles++;
      const j = await soft(typeof pr?.url === "string" ? pr.url : `https://api.github.com/repos/${repo}/pulls/${num}`);
      const t: string = typeof j?.title === "string" ? j.title : "";
      titleCache.set(short, t);
      title = t;
    }
    return title ? `${short} ${title}` : short;
  };

  for (const ev of inRange) {
    const repo = ev.repo?.name ?? "?";
    const p = ev.payload ?? {};
    switch (ev.type) {
      case "PushEvent": {
        const branch = String(p.ref ?? "").replace(/^refs\/heads\//, "");
        const hit = a.pushes.find((x) => x.repo === repo && x.branch === branch);
        if (hit) hit.pushes++; else a.pushes.push({ repo, pushes: 1, branch });
        if (typeof p.head === "string") heads.set(`${repo}|${branch}`, p.head);
        break;
      }
      case "PullRequestEvent":
        if (p.action === "opened" || p.action === "reopened") a.prsOpened.push(await label(repo, p.pull_request, p.number));
        else if (p.action === "merged" || (p.action === "closed" && p.pull_request?.merged)) a.prsMerged.push(await label(repo, p.pull_request, p.number));
        else continue;
        break;
      case "PullRequestReviewEvent":
        a.reviews.push(await label(repo, p.pull_request, undefined));
        break;
      case "IssuesEvent":
        if (p.action === "opened" || p.action === "closed") {
          const short = `${repo.split("/")[1] ?? repo}#${p.issue?.number ?? "?"}`;
          a.issues.push(p.issue?.title ? `${short} ${p.issue.title}` : short);
        } else continue;
        break;
      case "IssueCommentEvent":
      case "PullRequestReviewCommentEvent":
      case "CommitCommentEvent":
        a.comments++;
        break;
      default:
        continue;
    }
    repos.add(repo);
  }
  a.repos = [...repos];

  // PushEvent no longer lists commits; the commits API (no file diffs) gives yesterday's messages.
  for (const p of a.pushes.slice(0, MAX_COMMIT_LOOKUPS)) {
    const q = new URLSearchParams({ sha: p.branch, author: login, since: range.start.toISOString(), until: range.end.toISOString(), per_page: String(COMMITS_PER_LOOKUP) });
    let list = await soft(`https://api.github.com/repos/${p.repo}/commits?${q}`);
    // None authored by the user (a GitHub Action or bot pushing as them): describe the pushed head commit instead.
    const head = heads.get(`${p.repo}|${p.branch}`);
    if (Array.isArray(list) && !list.length && head) list = await soft(`https://api.github.com/repos/${p.repo}/commits?${new URLSearchParams({ sha: head, per_page: "1" })}`);
    if (!Array.isArray(list)) continue;
    const short = p.repo.split("/")[1] ?? p.repo;
    for (const c of list) {
      const first = String(c?.commit?.message ?? "").split("\n")[0].trim().slice(0, 100);
      if (first) a.commits.push(`${short}: ${first}`);
    }
  }
  return a;
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

export function isQuiet(a: Activity): boolean {
  return !a.pushes.length && !a.prsOpened.length && !a.prsMerged.length && !a.reviews.length && !a.issues.length && !a.comments;
}

export function countsLine(a: Activity): string {
  if (isQuiet(a)) return "quiet day";
  const parts: string[] = [];
  const pushes = a.pushes.reduce((n, p) => n + p.pushes, 0);
  if (pushes) parts.push(`${plural(pushes, "push", "pushes")} to ${plural(new Set(a.pushes.map((p) => p.repo)).size, "repo")}`);
  if (a.prsOpened.length) parts.push(`${plural(a.prsOpened.length, "PR")} opened`);
  if (a.prsMerged.length) parts.push(`${plural(a.prsMerged.length, "PR")} merged`);
  if (a.reviews.length) parts.push(plural(a.reviews.length, "review"));
  if (a.issues.length) parts.push(plural(a.issues.length, "issue"));
  if (a.comments) parts.push(plural(a.comments, "comment"));
  return parts.join(" · ");
}

const SYSTEM = "You get a developer's commit messages and the titles of their pull requests, reviews and issues from yesterday. "
  + "Write ONE short plain-text line (max 15 words) saying what the work was about. "
  + "No numbers or counts (they are shown separately), no markdown, no emojis, no preamble.";

/** The counts line is built here from the events, so it is always true. AI only adds what the work was about. */
export async function summarize(ctx: Ctx, kind: "work" | "personal", a: Activity): Promise<string[]> {
  if (isQuiet(a)) return ["quiet day"];
  const counts = countsLine(a);
  const titles = { commits: a.commits, opened: a.prsOpened, merged: a.prsMerged, reviewed: a.reviews, issues: a.issues };
  if (!Object.values(titles).some((t) => t.length)) return [counts];
  const out = await ctx.ai.complete(SYSTEM, JSON.stringify({ account: kind, repos: a.repos, ...titles }), { maxTokens: 60 });
  const line = (out ?? "").split("\n").map((l) => l.replace(/^\s*(?:[-*•]|\d+[.)])\s*/, "").trim()).find(Boolean);
  return line ? [counts, line.length > 140 ? `${line.slice(0, 139)}…` : line] : [counts];
}

const ACCOUNTS = [
  { kind: "work" as const, heading: "💼 Work GitHub" },
  { kind: "personal" as const, heading: "🏠 Personal GitHub" },
];

export const githubModule: Module = {
  id: "github",
  title: "GitHub summary",
  enabledByDefault: true,
  settings: [
    { key: "work_login", label: "Work GitHub username", type: "text" },
    { key: "work_token", label: "Work token (read-only)", type: "secret", help: "Fine-grained, read-only. See docs/setup-github.md." },
    { key: "personal_login", label: "Personal GitHub username", type: "text" },
    { key: "personal_token", label: "Personal token", type: "secret", help: "Fine-grained, read-only. See docs/setup-github.md." },
  ],
  async digest(ctx) {
    const range = localDayRange(addDays(ctx.local.date, -1), ctx.tz);
    const sections: Section[] = [];
    for (const acc of ACCOUNTS) {
      const login = (await ctx.setting("github", `${acc.kind}_login`)).trim();
      if (!login) continue;
      const token = (await ctx.store.getSecret(`github.${acc.kind}_token`)) ?? "";
      if (!token) { sections.push({ heading: acc.heading, lines: ["add a read-only token in setup to see activity"] }); continue; }
      try {
        const a = await fetchActivity(ctx.deps, login, token, range);
        sections.push({ heading: acc.heading, lines: await summarize(ctx, acc.kind, a) });
      } catch (err) {
        ctx.log(`github ${acc.kind}: ${err instanceof Error ? err.message : String(err)}`);
        sections.push({ heading: acc.heading, lines: [err instanceof GitHubAuthError ? "⚠️ token rejected — update it in setup" : err instanceof GitHubRateLimitError ? "⚠️ GitHub rate limit hit — try /digest later" : "⚠️ couldn't reach GitHub"] });
      }
    }
    return sections.length ? sections : null;
  },
};
