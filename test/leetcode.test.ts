import { describe, expect, it } from "vitest";
import { buildCtx } from "../src/core/ctx";
import { fetchDaily, leetcodeModule } from "../src/modules/leetcode";
import { FakeTransport, fakeFetch, json, testDeps, testEnv } from "./helpers";

const e = testEnv();
const LC = "POST https://leetcode.com/graphql";
const daily = {
  data: { activeDailyCodingChallengeQuestion: {
    date: "2026-12-06", link: "/problems/resulting-string-after-adjacent-removals/",
    question: { title: "Resulting String After Adjacent Removals", difficulty: "Medium", questionFrontendId: "3561" },
  } },
};

describe("leetcode", () => {
  it("fetchDaily parses the daily question and sends the right headers", async () => {
    const f = fakeFetch({ [LC]: () => json(daily) });
    expect(await fetchDaily(testDeps({ fetch: f }))).toEqual({
      id: "3561", title: "Resulting String After Adjacent Removals", difficulty: "Medium",
      url: "https://leetcode.com/problems/resulting-string-after-adjacent-removals/",
    });
    expect(f.calls[0].headers.get("referer")).toBe("https://leetcode.com");
    expect(((await f.calls[0].json()) as { query: string }).query).toContain("activeDailyCodingChallengeQuestion");
  });

  it("digest line and Open button", async () => {
    const ctx = await buildCtx(e, testDeps({ fetch: fakeFetch({ [LC]: () => json(daily) }), transport: new FakeTransport() }));
    const s = await leetcodeModule.digest!(ctx);
    expect(s).toEqual({
      heading: "🧩 LeetCode daily",
      lines: ["3561. Resulting String After Adjacent Removals · Medium"],
      buttons: [[{ label: "Open LeetCode", url: "https://leetcode.com/problems/resulting-string-after-adjacent-removals/" }]],
    });
  });

  it("403 HTML → unavailable today, no button", async () => {
    const f = fakeFetch({ [LC]: () => new Response("<html>blocked</html>", { status: 403, headers: { "content-type": "text/html" } }) });
    const ctx = await buildCtx(e, testDeps({ fetch: f, transport: new FakeTransport() }));
    expect(await leetcodeModule.digest!(ctx)).toEqual({ heading: "🧩 LeetCode daily", lines: ["unavailable today"] });
  });

  it("/lc sends it as its own message", async () => {
    const t = new FakeTransport();
    const ctx = await buildCtx(e, testDeps({ fetch: fakeFetch({ [LC]: () => json(daily) }), transport: t }));
    await leetcodeModule.commands!.find((c) => c.name === "lc")!.run(ctx, "");
    expect(t.sent[0].sections?.[0].lines).toEqual(["3561. Resulting String After Adjacent Removals · Medium"]);
    expect(t.sent[0].buttons?.[0][0]).toMatchObject({ label: "Open LeetCode" });
  });
});
