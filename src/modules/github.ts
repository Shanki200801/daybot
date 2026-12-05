import type { Ctx, Module, Section } from "../core/module";
import { addDays, localDayRange } from "../core/time";
import type { Deps } from "../env";

export interface Activity {
  pushes: { repo: string; commits: number; branch: string }[];
  prsOpened: string[];
  prsMerged: string[];
  reviews: string[];
  issues: string[];
  comments: number;
  repos: string[];
}

/** 401/403 from GitHub: the token is wrong, expired or lacks access. */
export class GitHubAuthError extends Error {}
/** 403/429 with the rate limit exhausted. */
export class GitHubRateLimitError extends Error {}

const PER_PAGE = 100;
const MAX_PAGES = 3;
/** Extra lookups per account; Workers' free plan allows 50 subrequests per invocation in total. */
const MAX_COMPARES = 8;
const MAX_TITLES = 4;

interface GhEvent { type: string; created_at: string; repo?: { name?: string }; payload?: any }

/**
 * Yesterday's activity from the Events API. Events arrive unordered, PushEvent no longer carries
 * commit counts (we ask the compare API, within a budget) and PR payloads may lack titles.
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
    if (res.status === 429 || (res.status === 403 && res.headers.get("x-ratelimit-remaining") === "0")) throw new GitHubRateLimitError(`github ${login}: rate limited`);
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

  const a: Activity = { pushes: [], prsOpened: [], prsMerged: [], reviews: [], issues: [], comments: 0, repos: [] };
  const repos = new Set<string>();
  let compares = 0, titles = 0;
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
        let commits: number;
        if (typeof p.distinct_size === "number") commits = p.distinct_size;
        else if (typeof p.size === "number") commits = p.size;
        else {
          commits = 1;
          if (p.before && p.head && !/^0+$/.test(String(p.before)) && compares < MAX_COMPARES) {
            compares++;
            const j = await soft(`https://api.github.com/repos/${repo}/compare/${p.before}...${p.head}`);
            if (typeof j?.total_commits === "number") commits = j.total_commits;
          }
        }
        const branch = String(p.ref ?? "").replace(/^refs\/heads\//, "");
        const hit = a.pushes.find((x) => x.repo === repo && x.branch === branch);
        if (hit) hit.commits += commits; else a.pushes.push({ repo, commits, branch });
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
  return a;
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

export function isQuiet(a: Activity): boolean {
  return !a.pushes.some((p) => p.commits > 0) && !a.prsOpened.length && !a.prsMerged.length && !a.reviews.length && !a.issues.length && !a.comments;
}

export function countsLine(a: Activity): string {
  if (isQuiet(a)) return "quiet day";
  const parts: string[] = [];
  const commits = a.pushes.reduce((n, p) => n + p.commits, 0);
  if (commits) parts.push(`${plural(commits, "commit")} in ${plural(new Set(a.pushes.filter((p) => p.commits).map((p) => p.repo)).size, "repo")}`);
  if (a.prsOpened.length) parts.push(`${plural(a.prsOpened.length, "PR")} opened`);
  if (a.prsMerged.length) parts.push(`${plural(a.prsMerged.length, "PR")} merged`);
  if (a.reviews.length) parts.push(plural(a.reviews.length, "review"));
  if (a.issues.length) parts.push(plural(a.issues.length, "issue"));
  if (a.comments) parts.push(plural(a.comments, "comment"));
  return parts.join(" · ");
}

const SYSTEM = "Summarise a developer's GitHub activity for yesterday in at most 3 short plain-text lines. No markdown, no emojis, no preamble.";

export async function summarize(ctx: Ctx, kind: "work" | "personal", a: Activity): Promise<string[]> {
  if (isQuiet(a)) return ["quiet day"];
  const out = await ctx.ai.complete(SYSTEM, JSON.stringify({ account: kind, ...a }), { maxTokens: 200 });
  const lines = (out ?? "").split("\n").map((l) => l.replace(/^\s*(?:[-*•]|\d+[.)])\s*/, "").trim()).filter(Boolean).slice(0, 3);
  return lines.length ? lines : [countsLine(a)];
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
    { key: "personal_token", label: "Personal token", type: "secret", help: "Fine-grained: Contents + Metadata read; add Models: read to use it for AI." },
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
