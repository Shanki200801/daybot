import { describe, expect, it } from "vitest";
import { type AiBinding, DEFAULT_MODEL, makeAi } from "../src/ai/models";
import { buildCtx } from "../src/core/ctx";
import { testDeps, testEnv } from "./helpers";

type Call = { model: string; input: Record<string, unknown> };

function fakeAi(reply: (call: Call) => unknown): AiBinding & { calls: Call[] } {
  const calls: Call[] = [];
  return {
    calls,
    async run(model: string, input: Record<string, unknown>) {
      const call = { model, input };
      calls.push(call);
      return reply(call);
    },
  };
}

function setup(reply: (call: Call) => unknown) {
  const binding = fakeAi(reply);
  const logs: string[] = [];
  const ai = makeAi(binding, "@cf/test/model", (m) => logs.push(m));
  return { ai, binding, logs };
}

describe("Workers AI client", () => {
  it("returns the completion text and sends model, messages and max_tokens", async () => {
    const { ai, binding } = setup(() => ({ response: "hello" }));
    expect(await ai.complete("sys", "hi")).toBe("hello");
    expect(binding.calls[0].model).toBe("@cf/test/model");
    expect(binding.calls[0].input.messages).toEqual([{ role: "system", content: "sys" }, { role: "user", content: "hi" }]);
    expect(binding.calls[0].input.max_tokens).toBe(300);
    expect(binding.calls[0].input.response_format).toBeUndefined();
  });

  it("json:true asks for a JSON object and returns it as a string, even when the binding parsed it", async () => {
    const { ai, binding } = setup(() => ({ response: { board: "ideas" } }));
    expect(await ai.complete("s", "u", { json: true, maxTokens: 50 })).toBe('{"board":"ideas"}');
    expect(binding.calls[0].input.response_format).toEqual({ type: "json_object" });
    expect(binding.calls[0].input.max_tokens).toBe(50);
  });

  it("accepts an OpenAI-shaped result", async () => {
    const { ai } = setup(() => ({ choices: [{ message: { content: "hey" } }] }));
    expect(await ai.complete("s", "u")).toBe("hey");
  });

  it("an error or an empty answer is null and logged", async () => {
    const failing = setup(() => { throw new Error("quota exceeded"); });
    expect(await failing.ai.complete("s", "u")).toBeNull();
    expect(failing.logs.join("\n")).toContain("quota exceeded");
    expect(await setup(() => ({ response: "  " })).ai.complete("s", "u")).toBeNull();
    expect(await setup(() => "OK").ai.complete("s", "u")).toBeNull();
  });

  it("no binding: null", async () => {
    expect(await makeAi(undefined, DEFAULT_MODEL, () => {}).complete("s", "u")).toBeNull();
  });
});

describe("ctx.ai", () => {
  it("uses the Workers AI binding with the configured model and needs no token", async () => {
    const binding = fakeAi(() => ({ response: "summary" }));
    const ctx = await buildCtx(testEnv(), testDeps({ ai: binding }));
    expect(await ctx.ai.complete("s", "u")).toBe("summary");
    expect(binding.calls[0].model).toBe(DEFAULT_MODEL);
  });

  it("AI switched off in setup: no call", async () => {
    const env = testEnv();
    await env.DB.prepare("INSERT INTO settings (module, key, value) VALUES ('ai', 'enabled', 'off') ON CONFLICT(module, key) DO UPDATE SET value = 'off'").run();
    const binding = fakeAi(() => ({ response: "x" }));
    const ctx = await buildCtx(env, testDeps({ ai: binding }));
    expect(await ctx.ai.complete("s", "u")).toBeNull();
    expect(binding.calls).toHaveLength(0);
    await env.DB.prepare("DELETE FROM settings WHERE module = 'ai'").run();
  });
});
