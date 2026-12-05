import type { Module, Section } from "../core/module";
import { sendSafe } from "../core/send";
import type { Deps } from "../env";

const GRAPHQL = "https://leetcode.com/graphql";
const QUERY = "query{activeDailyCodingChallengeQuestion{date link question{title difficulty questionFrontendId}}}";

export interface Daily { id: string; title: string; difficulty: string; url: string }

export async function fetchDaily(deps: Deps): Promise<Daily | null> {
  try {
    const res = await deps.fetch(GRAPHQL, {
      method: "POST",
      headers: { "content-type": "application/json", referer: "https://leetcode.com", "user-agent": "Mozilla/5.0 daybot" },
      body: JSON.stringify({ query: QUERY }),
      signal: AbortSignal.timeout(8000),
    });
    if (!res.ok || !(res.headers.get("content-type") ?? "").includes("json")) return null;
    const d = ((await res.json()) as any)?.data?.activeDailyCodingChallengeQuestion;
    const q = d?.question;
    if (!q?.title || typeof d.link !== "string") return null;
    return { id: String(q.questionFrontendId ?? ""), title: String(q.title), difficulty: String(q.difficulty ?? ""), url: `https://leetcode.com${d.link}` };
  } catch {
    return null;
  }
}

async function section(deps: Deps): Promise<Section> {
  const heading = "🧩 LeetCode daily";
  const q = await fetchDaily(deps);
  if (!q) return { heading, lines: ["unavailable today"] };
  return { heading, lines: [`${q.id}. ${q.title} · ${q.difficulty}`], buttons: [[{ label: "Open LeetCode", url: q.url }]] };
}

export const leetcodeModule: Module = {
  id: "leetcode",
  title: "LeetCode daily",
  enabledByDefault: true,
  settings: [],
  digest: (ctx) => section(ctx.deps),
  commands: [{
    name: "lc", description: "Today's LeetCode question",
    async run(ctx) {
      const s = await section(ctx.deps);
      await sendSafe(ctx, { sections: [{ heading: s.heading, lines: s.lines }], buttons: s.buttons });
    },
  }],
};
