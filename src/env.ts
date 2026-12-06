import type { Transport } from "tgnotify/core";
import type { AiBinding } from "./ai/models";

/** Bindings and deploy-time secrets (never in the repo). */
export interface Env {
  DB: D1Database;
  OWNER_EMAIL: string;
  GOOGLE_CLIENT_ID: string;
  GOOGLE_CLIENT_SECRET: string;
  /** base64, 32 bytes: AES-GCM key for secrets stored in D1. */
  APP_KEY: string;
  /** ≥ 32 chars: signs session cookies and CSRF tokens. */
  SESSION_SECRET: string;
  PUBLIC_URL?: string;
  /** Workers AI binding: free summaries and classification, no token needed. */
  AI?: AiBinding;
  /** Service binding to the board worker (skips the public internet and worker-to-worker fetch limits). */
  BOARD?: Fetcher;
}

/** Everything that touches the outside world, injectable for tests. */
export interface Deps {
  fetch: typeof fetch;
  now: () => Date;
  transport?: Transport;
  ai?: AiBinding;
  board?: Fetcher;
}

export const defaultDeps = (env?: Env): Deps => ({
  fetch: globalThis.fetch.bind(globalThis),
  now: () => new Date(),
  ai: env?.AI,
  board: env?.BOARD,
});
