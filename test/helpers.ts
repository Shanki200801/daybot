import { env } from "cloudflare:test";
import type { Incoming, MessageRef, OutMessage, Transport } from "tgnotify/core";
import type { Deps, Env } from "../src/env";

/** Records everything a module sends; never touches the network. */
export class FakeTransport implements Transport {
  readonly name = "fake";
  readonly capabilities = { freeText: true, maxButtonsPerRow: 8 };
  sent: OutMessage[] = [];
  edits: { ref: MessageRef; msg: OutMessage }[] = [];
  acks: string[] = [];
  private next = 1;
  async send(msg: OutMessage, chat?: string): Promise<MessageRef> {
    this.sent.push(msg);
    return { transport: "fake", chat: chat ?? "1", ids: [this.next++] };
  }
  async edit(ref: MessageRef, msg: OutMessage): Promise<void> { this.edits.push({ ref, msg }); }
  async parse(): Promise<Incoming | null> { return null; }
  async ack(inc: Incoming, toast?: string): Promise<void> {
    if (inc.kind === "action") this.acks.push(toast ?? inc.action);
  }
}

type Route = (req: Request) => Response | Promise<Response>;

/** fetch double keyed by "METHOD https://host/path" (query ignored). Unmatched requests throw. */
export function fakeFetch(routes: Record<string, Route>): typeof fetch & { calls: Request[] } {
  const calls: Request[] = [];
  const f = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const req = new Request(input as any, init);
    calls.push(req.clone());
    const u = new URL(req.url);
    const key = `${req.method} ${u.origin}${u.pathname}`;
    const h = routes[key];
    if (!h) throw new Error(`fakeFetch: no route for ${key}`);
    return h(req);
  }) as typeof fetch & { calls: Request[] };
  f.calls = calls;
  return f;
}

export const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

export function fixedClock(iso: string): () => Date {
  const t = new Date(iso).getTime();
  return () => new Date(t);
}

export function testEnv(): Env {
  return env as unknown as Env;
}

export function testDeps(over: Partial<Deps> = {}): Deps {
  return {
    fetch: (async () => { throw new Error("network disabled in tests"); }) as unknown as typeof fetch,
    now: () => new Date("2026-12-06T00:15:00Z"),
    ...over,
  };
}
