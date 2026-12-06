import type { Module } from "../core/module";

/** Text completion used by modules (classification, summaries). null = AI unavailable; callers fall back. */
export interface Ai {
  complete(system: string, user: string, opts?: { json?: boolean; maxTokens?: number }): Promise<string | null>;
}

/** The slice of the Workers AI binding (`env.AI`) daybot uses. */
export interface AiBinding {
  run(model: string, input: Record<string, unknown>): Promise<unknown>;
}

export const nullAi: Ai = { complete: async () => null };

/** Workers AI models; all run on the free daily allowance of the deployer's own Cloudflare account. */
export const MODELS = [
  "@cf/meta/llama-3.3-70b-instruct-fp8-fast",
  "@cf/meta/llama-4-scout-17b-16e-instruct",
  "@cf/mistralai/mistral-small-3.1-24b-instruct",
] as const;
export const DEFAULT_MODEL = MODELS[0];
const TIMEOUT_MS = 15000;

function text(out: unknown): string | null {
  if (!out || typeof out !== "object") return null;
  const o = out as { response?: unknown; choices?: { message?: { content?: unknown } }[] };
  const r = o.response ?? o.choices?.[0]?.message?.content;
  if (typeof r === "string") return r.trim() ? r : null;
  if (r && typeof r === "object") return JSON.stringify(r);
  return null;
}

export function makeAi(binding: AiBinding | undefined, model: string, log: (m: string) => void): Ai {
  return {
    async complete(system, user, opts = {}) {
      if (!binding) return null;
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        const out = await Promise.race([
          binding.run(model || DEFAULT_MODEL, {
            messages: [{ role: "system", content: system }, { role: "user", content: user }],
            max_tokens: opts.maxTokens ?? 300,
            ...(opts.json ? { response_format: { type: "json_object" } } : {}),
          }),
          new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error("timed out")), TIMEOUT_MS); }),
        ]);
        const t = text(out);
        if (t === null) log("ai: empty completion");
        return t;
      } catch (err) {
        log(`ai: ${err instanceof Error ? err.message : String(err)}`);
        return null;
      } finally {
        clearTimeout(timer);
      }
    },
  };
}

/** Settings-only module so the setup page renders the AI fields. */
export const aiModule: Module = {
  id: "ai",
  title: "AI (Cloudflare Workers AI)",
  enabledByDefault: true,
  settings: [
    { key: "model", label: "Model", type: "select", options: [...MODELS], default: DEFAULT_MODEL },
  ],
};
