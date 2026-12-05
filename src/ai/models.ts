import { redact } from "../core/crypto";
import type { Module } from "../core/module";
import type { Deps } from "../env";

/** Text completion used by modules (classification, summaries). null = AI unavailable; callers fall back. */
export interface Ai {
  complete(system: string, user: string, opts?: { json?: boolean; maxTokens?: number }): Promise<string | null>;
}

export const nullAi: Ai = { complete: async () => null };

export const MODELS_URL = "https://models.github.ai/inference/chat/completions";
export const DEFAULT_MODEL = "openai/gpt-4.1-mini";
const TIMEOUT_MS = 8000;

export function makeAi(deps: Deps, token: string | null, model: string, log: (m: string) => void): Ai {
  const fail = (why: string) => { log(redact(`ai: ${why}`, token ? [token] : [])); return null; };
  return {
    async complete(system, user, opts = {}) {
      if (!token) return null;
      let res: Response;
      try {
        res = await deps.fetch(MODELS_URL, {
          method: "POST",
          headers: {
            authorization: `Bearer ${token}`,
            accept: "application/vnd.github+json",
            "x-github-api-version": "2022-11-28",
            "content-type": "application/json",
          },
          body: JSON.stringify({
            model: model || DEFAULT_MODEL,
            messages: [{ role: "system", content: system }, { role: "user", content: user }],
            max_tokens: opts.maxTokens ?? 300,
            ...(opts.json ? { response_format: { type: "json_object" } } : {}),
          }),
          signal: AbortSignal.timeout(TIMEOUT_MS),
        });
      } catch (err) {
        return fail(`request failed: ${err instanceof Error ? err.message : String(err)}`);
      }
      if (res.status !== 200) return fail(`HTTP ${res.status}`);
      if (!(res.headers.get("content-type") ?? "").includes("json")) return fail(`non-JSON response (${res.headers.get("content-type") ?? "none"})`);
      try {
        const b = (await res.json()) as { choices?: { message?: { content?: unknown } }[] };
        const c = b.choices?.[0]?.message?.content;
        return typeof c === "string" && c.trim() ? c : fail("empty completion");
      } catch {
        return fail("unparseable JSON");
      }
    },
  };
}

/** Settings-only module so the setup page renders the AI fields. */
export const aiModule: Module = {
  id: "ai",
  title: "AI (GitHub Models)",
  enabledByDefault: true,
  settings: [
    { key: "model", label: "Model", type: "select", options: ["openai/gpt-4.1-mini", "openai/gpt-4.1", "meta/Llama-3.3-70B-Instruct"], default: DEFAULT_MODEL },
    { key: "token", label: "GitHub token with Models: read", type: "secret", help: "Leave blank to use the personal GitHub token from the GitHub section." },
  ],
};
