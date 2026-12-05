import { describe, expect, it } from "vitest";
import { makeAi, MODELS_URL } from "../src/ai/models";
import { fakeFetch, json, testDeps } from "./helpers";

const TOKEN = "github_pat_TOPSECRET";

function setup(handler: (req: Request) => Response | Promise<Response>, token: string | null = TOKEN) {
  const f = fakeFetch({ [`POST ${MODELS_URL}`]: handler });
  const logs: string[] = [];
  const ai = makeAi(testDeps({ fetch: f }), token, "openai/gpt-4.1-mini", (m) => logs.push(m));
  return { ai, f, logs };
}

describe("GitHub Models client", () => {
  it("returns the completion text", async () => {
    const { ai, f } = setup(() => json({ choices: [{ message: { content: "hello" } }] }));
    expect(await ai.complete("sys", "hi")).toBe("hello");
    const req = f.calls[0];
    expect(req.headers.get("authorization")).toBe(`Bearer ${TOKEN}`);
    expect(req.headers.get("x-github-api-version")).toBe("2022-11-28");
    const body = (await req.json()) as Record<string, unknown>;
    expect(body.model).toBe("openai/gpt-4.1-mini");
    expect(body.max_tokens).toBe(300);
    expect(body.messages).toEqual([{ role: "system", content: "sys" }, { role: "user", content: "hi" }]);
    expect(body.response_format).toBeUndefined();
  });

  it("json:true sends response_format", async () => {
    const { ai, f } = setup(() => json({ choices: [{ message: { content: "{}" } }] }));
    await ai.complete("s", "u", { json: true, maxTokens: 50 });
    const body = (await f.calls[0].json()) as Record<string, unknown>;
    expect(body.response_format).toEqual({ type: "json_object" });
    expect(body.max_tokens).toBe(50);
  });

  it("an intercepted 200 text/plain OK is null", async () => {
    const { ai, logs } = setup(() => new Response("OK", { headers: { "content-type": "text/plain" } }));
    expect(await ai.complete("s", "u")).toBeNull();
    expect(logs.length).toBeGreaterThan(0);
  });

  it("401 is null and the log never contains the token", async () => {
    const { ai, logs } = setup(() => json({ error: { message: `bad credentials ${TOKEN}` } }, 401));
    expect(await ai.complete("s", "u")).toBeNull();
    expect(logs.join("\n")).not.toContain(TOKEN);
  });

  it("missing content is null; a network error is null", async () => {
    expect(await setup(() => json({ choices: [] })).ai.complete("s", "u")).toBeNull();
    expect(await setup(() => { throw new Error(`boom ${TOKEN}`); }).ai.complete("s", "u")).toBeNull();
  });

  it("no token: null without calling the network", async () => {
    const { ai, f } = setup(() => json({}), null);
    expect(await ai.complete("s", "u")).toBeNull();
    expect(f.calls).toHaveLength(0);
  });
});
