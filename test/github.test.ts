import { beforeEach, describe, expect, it } from "vitest";
import { buildCtx } from "../src/core/ctx";
import type { Ctx, Section } from "../src/core/module";
import { Store } from "../src/core/store";
import { localDayRange } from "../src/core/time";
import { countsLine, fetchActivity, githubModule } from "../src/modules/github";
import events from "./fixtures/events-personal.json";
import { FakeTransport, fakeFetch, fixedClock, json, testDeps, testEnv } from "./helpers";

const e = testEnv();
const store = () => new Store(e.DB, e.APP_KEY);
const NOW = "2026-12-06T00:15:00Z"; // 05:45 IST
const PERSONAL = "GET https://api.github.com/users/octo-personal/events";
const WORK = "GET https://api.github.com/users/octo-work/events";
const yesterday = localDayRange("2026-12-05", "Asia/Kolkata");
const extras = {
  "GET https://api.github.com/repos/octo-personal/daybot/compare/a0...a1": () => json({ total_commits: 3 }),
  "GET https://api.github.com/repos/octo-personal/tgnotify/pulls/2": () => json({ title: "feat: messaging SDK" }),
};

async function ctxWith(routes: Parameters<typeof fakeFetch>[0], ai: string | null = null): Promise<Ctx> {
  const ctx = await buildCtx(e, testDeps({ fetch: fakeFetch(routes), now: fixedClock(NOW), transport: new FakeTransport() }));
  return { ...ctx, ai: { complete: async () => ai } };
}

beforeEach(async () => {
  await e.DB.exec("DELETE FROM settings; DELETE FROM secrets;");
  await store().set("github", "personal_login", "octo-personal");
  await store().setSecret("github.personal_token", "tok_personal");
});

describe("fetchActivity", () => {
  it("counts yesterday in IST only, maps PRs/reviews/issues/comments", async () => {
    const f = fakeFetch({ [PERSONAL]: () => json(events), ...extras });
    const a = await fetchActivity(testDeps({ fetch: f }), "octo-personal", "tok", yesterday);
    expect(a.pushes).toEqual([{ repo: "octo-personal/notes", pushes: 1, branch: "main" }, { repo: "octo-personal/daybot", pushes: 1, branch: "main" }]);
    expect(f.calls.some((c) => c.url.includes("/compare/"))).toBe(false); // compare bodies are huge; not used
    expect(a.prsMerged).toEqual(["tgnotify#2 feat: messaging SDK"]);
    expect(a.prsOpened).toEqual(["tgnotify#3 docs: readme"]);
    expect(a.reviews).toEqual(["tgnotify#4 fix: typo"]);
    expect(a.issues).toEqual(["daybot#1 board ideas"]);
    expect(a.comments).toBe(1);
    expect(a.repos.sort()).toEqual(["octo-personal/daybot", "octo-personal/notes", "octo-personal/tgnotify"]);
    expect(f.calls.filter((c) => c.url.includes("/events"))).toHaveLength(1); // page not full
    expect(f.calls[0].headers.get("authorization")).toBe("Bearer tok");
    expect(f.calls[0].headers.get("user-agent")).toBe("daybot");
  });

  it("fetches yesterday's commit messages for pushed branches: first lines, own commits, small pages", async () => {
    const commits = (msgs: string[]) => () => json(msgs.map((m) => ({ commit: { message: m } })));
    const f = fakeFetch({
      [PERSONAL]: () => json(events), ...extras,
      "GET https://api.github.com/repos/octo-personal/notes/commits": commits(["Add reading list\n\nlong body", "Fix typo"]),
      "GET https://api.github.com/repos/octo-personal/daybot/commits": commits(["feat: idea board"]),
    });
    const a = await fetchActivity(testDeps({ fetch: f }), "octo-personal", "tok", yesterday);
    expect(a.commits).toEqual(["notes: Add reading list", "notes: Fix typo", "daybot: feat: idea board"]);
    const q = new URL(f.calls.find((c) => c.url.includes("/notes/commits"))!.url).searchParams;
    expect(Object.fromEntries(q)).toEqual({ sha: "main", author: "octo-personal", since: yesterday.start.toISOString(), until: yesterday.end.toISOString(), per_page: "5" });
  });

  it("a push with none of the user's own commits (e.g. a GitHub Action) falls back to the pushed head commit", async () => {
    const f = fakeFetch({
      [PERSONAL]: () => json(events), ...extras,
      "GET https://api.github.com/repos/octo-personal/daybot/commits": (req) =>
        new URL(req.url).searchParams.has("author") ? json([]) : json([{ commit: { message: "daily brief 2026-12-05" } }]),
    });
    const a = await fetchActivity(testDeps({ fetch: f }), "octo-personal", "tok", yesterday);
    expect(a.commits).toEqual(["daybot: daily brief 2026-12-05"]);
    const fallback = f.calls.filter((c) => c.url.includes("/daybot/commits")).map((c) => Object.fromEntries(new URL(c.url).searchParams))[1];
    expect(fallback).toEqual({ sha: "a1", per_page: "1" });
  });

  it("a failed commit lookup leaves the counts intact", async () => {
    const f = fakeFetch({ [PERSONAL]: () => json(events), ...extras });
    const a = await fetchActivity(testDeps({ fetch: f }), "octo-personal", "tok", yesterday);
    expect(a.commits).toEqual([]);
    expect(a.pushes).toHaveLength(2);
  });

  it("a PR title lookup failure keeps the number", async () => {
    const f = fakeFetch({ [PERSONAL]: () => json(events), "GET https://api.github.com/repos/octo-personal/tgnotify/pulls/2": () => json({}, 404) });
    const a = await fetchActivity(testDeps({ fetch: f }), "octo-personal", "tok", yesterday);
    expect(a.prsMerged).toEqual(["tgnotify#2"]);
  });

  it("stops paging when a full page has nothing inside or after the range", async () => {
    const old = Array.from({ length: 100 }, () => ({ type: "WatchEvent", created_at: "2026-12-01T12:00:00Z", repo: { name: "a/b" }, payload: {} }));
    const f = fakeFetch({ [PERSONAL]: () => json(old) });
    await fetchActivity(testDeps({ fetch: f }), "octo-personal", "tok", yesterday);
    expect(f.calls).toHaveLength(1);
  });

  it("pages while every event is still inside the range (max 3 pages)", async () => {
    const page = Array.from({ length: 100 }, () => ({ type: "WatchEvent", created_at: "2026-12-05T12:00:00Z", repo: { name: "a/b" }, payload: {} }));
    const f = fakeFetch({ [PERSONAL]: () => json(page) });
    await fetchActivity(testDeps({ fetch: f }), "octo-personal", "tok", yesterday);
    expect(f.calls.map((c) => new URL(c.url).searchParams.get("page"))).toEqual(["1", "2", "3"]);
  });

  it("countsLine", () => {
    expect(countsLine({ pushes: [], prsOpened: [], prsMerged: [], reviews: [], issues: [], comments: 0, repos: [], commits: [] })).toBe("quiet day");
    expect(countsLine({ pushes: [{ repo: "a/x", pushes: 4, branch: "main" }, { repo: "a/y", pushes: 3, branch: "dev" }], prsOpened: [], prsMerged: ["#1 t"], reviews: ["a", "b", "c"], issues: [], comments: 0, repos: ["a/x", "a/y"], commits: [] }))
      .toBe("7 pushes to 2 repos · 1 PR merged · 3 reviews");
  });
});

describe("github digest", () => {
  it("AI unavailable → counts line", async () => {
    const s = (await githubModule.digest!(await ctxWith({ [PERSONAL]: () => json(events), ...extras }))) as Section[];
    expect(s).toEqual([{ heading: "🏠 Personal GitHub", lines: ["2 pushes to 2 repos · 1 PR opened · 1 PR merged · 1 review · 1 issue · 1 comment"] }]);
  });

  it("counts come from the code; AI adds one line about what the work was about", async () => {
    const s = (await githubModule.digest!(await ctxWith({ [PERSONAL]: () => json(events), ...extras }, "- Shipped the messaging SDK\nwith 3 commits\nx"))) as Section[];
    expect(s[0].lines).toEqual(["2 pushes to 2 repos · 1 PR opened · 1 PR merged · 1 review · 1 issue · 1 comment", "Shipped the messaging SDK"]);
  });

  it("pushes only: AI describes the commit messages; without messages, counts only and no AI call", async () => {
    const pushesOnly = (events as { type: string }[]).filter((ev) => ev.type === "PushEvent");
    const base = await ctxWith({ [PERSONAL]: () => json(pushesOnly), "GET https://api.github.com/repos/octo-personal/notes/commits": () => json([{ commit: { message: "Add reading list" } }]) });
    const seen: string[] = [];
    const withMsgs = (await githubModule.digest!({ ...base, ai: { complete: async (_s, u) => { seen.push(u); return "Started a reading list"; } } })) as Section[];
    expect(withMsgs[0].lines).toEqual(["2 pushes to 2 repos", "Started a reading list"]);
    expect(seen[0]).toContain("notes: Add reading list");

    let calls = 0;
    const bare = await ctxWith({ [PERSONAL]: () => json(pushesOnly) });
    const s = (await githubModule.digest!({ ...bare, ai: { complete: async () => { calls++; return "x"; } } })) as Section[];
    expect(s[0].lines).toEqual(["2 pushes to 2 repos"]);
    expect(calls).toBe(0);
  });

  it("a rejected work token warns and personal still renders", async () => {
    await store().set("github", "work_login", "octo-work");
    await store().setSecret("github.work_token", "tok_work");
    const s = (await githubModule.digest!(await ctxWith({ [PERSONAL]: () => json(events), ...extras, [WORK]: () => json({ message: "Bad credentials" }, 401) }))) as Section[];
    expect(s.map((x) => x.heading)).toEqual(["💼 Work GitHub", "🏠 Personal GitHub"]);
    expect(s[0].lines).toEqual(["⚠️ token rejected — update it in setup"]);
    expect(s[1].lines[0]).toContain("2 pushes");
  });

  it("a configured account without a token asks for one and makes no call", async () => {
    await store().set("github", "work_login", "octo-work");
    const ctx = await ctxWith({ [PERSONAL]: () => json(events), ...extras });
    const s = (await githubModule.digest!(ctx)) as Section[];
    expect(s[0]).toEqual({ heading: "💼 Work GitHub", lines: ["add a read-only token in setup to see activity"] });
    expect(s[1].lines[0]).toContain("2 pushes");
  });

  it("a 403 rate limit is reported as such, not as a bad token", async () => {
    const limited = () => new Response(JSON.stringify({ message: "API rate limit exceeded" }), { status: 403, headers: { "content-type": "application/json", "x-ratelimit-remaining": "0" } });
    const s = (await githubModule.digest!(await ctxWith({ [PERSONAL]: limited }))) as Section[];
    expect(s[0].lines).toEqual(["⚠️ GitHub rate limit hit — try /digest later"]);
  });

  it("a secondary rate limit (403 + retry-after) is not reported as a bad token", async () => {
    const limited = () => new Response(JSON.stringify({ message: "You have exceeded a secondary rate limit" }), { status: 403, headers: { "content-type": "application/json", "retry-after": "60" } });
    const s = (await githubModule.digest!(await ctxWith({ [PERSONAL]: limited }))) as Section[];
    expect(s[0].lines).toEqual(["⚠️ GitHub rate limit hit — try /digest later"]);
  });

  it("no events → quiet day, without asking the AI", async () => {
    let asked = false;
    const ctx = await ctxWith({ [PERSONAL]: () => json([]) });
    const s = (await githubModule.digest!({ ...ctx, ai: { complete: async () => { asked = true; return "x"; } } })) as Section[];
    expect(s[0].lines).toEqual(["quiet day"]);
    expect(asked).toBe(false);
  });

  it("no accounts configured → null", async () => {
    await e.DB.exec("DELETE FROM settings;");
    expect(await githubModule.digest!(await ctxWith({}))).toBeNull();
  });
});
