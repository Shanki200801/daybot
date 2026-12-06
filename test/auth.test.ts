import { describe, expect, it } from "vitest";
import { makeSessionCookie, readSession } from "../src/auth/session";
import { GOOGLE_TOKEN, GOOGLE_USERINFO } from "../src/auth/google";
import { Store } from "../src/core/store";
import { handleFetch } from "../src/web/routes";
import { fakeFetch, fixedClock, json, testDeps, testEnv } from "./helpers";

const env = testEnv();
const NOW = "2026-12-06T00:15:00Z";

function googleFetch(email: string, verified = true) {
  return fakeFetch({
    [`POST ${GOOGLE_TOKEN}`]: () => json({ access_token: "at-1", id_token: "x" }),
    [`GET ${GOOGLE_USERINFO}`]: () => json({ email, email_verified: verified }),
  });
}

async function callback(email: string, opts: { verified?: boolean; state?: string; cookieState?: string } = {}) {
  const state = opts.state ?? "st1";
  const req = new Request(`https://daybot.test/auth/google/callback?code=c1&state=${state}`, {
    headers: { cookie: `oauth_state=${opts.cookieState ?? "st1"}` },
  });
  return handleFetch(req, env, testDeps({ fetch: googleFetch(email, opts.verified ?? true), now: fixedClock(NOW) }));
}

const cookieOf = (res: Response) => (res.headers.get("set-cookie") ?? "").split(/,(?=\s*\w+=)/).find((c) => c.trim().startsWith("daybot_session=")) ?? "";

describe("google sign-in", () => {
  it("start sets state cookie and redirects to Google with openid email", async () => {
    const res = await handleFetch(new Request("https://daybot.test/auth/google/start"), env, testDeps());
    expect(res.status).toBe(302);
    const loc = new URL(res.headers.get("location")!);
    expect(loc.origin + loc.pathname).toBe("https://accounts.google.com/o/oauth2/v2/auth");
    expect(loc.searchParams.get("scope")).toBe("openid email");
    expect(loc.searchParams.get("redirect_uri")).toBe("https://daybot.test/auth/google/callback");
    expect(res.headers.get("set-cookie")).toContain(`oauth_state=${loc.searchParams.get("state")}`);
  });

  it("owner (any case) gets a session and lands on /setup", async () => {
    const res = await callback("Owner@Example.com");
    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toBe("/setup");
    expect(cookieOf(res)).toContain("daybot_session=");
    expect(await new Store(env.DB, env.APP_KEY).get("core", "public_url")).toBe("https://daybot.test");
  });

  it("someone else is refused", async () => {
    const res = await callback("intruder@example.com");
    expect(res.status).toBe(403);
    expect(cookieOf(res)).toBe("");
  });

  it("unverified email is refused", async () => {
    expect((await callback("owner@example.com", { verified: false })).status).toBe(403);
  });

  it("a Google error during sign-in shows a try-again page instead of crashing", async () => {
    const req = new Request("https://daybot.test/auth/google/callback?code=c1&state=st1", { headers: { cookie: "oauth_state=st1" } });
    const f = fakeFetch({ [`POST ${GOOGLE_TOKEN}`]: () => json({ error: "invalid_grant" }, 400) });
    const res = await handleFetch(req, env, testDeps({ fetch: f, now: fixedClock(NOW) }));
    expect(res.status).toBe(502);
    expect(await res.text()).toContain("Try again");
  });

  it("state mismatch is 400", async () => {
    expect((await callback("owner@example.com", { state: "a", cookieState: "b" })).status).toBe(400);
  });

  it("without a Google client configured, start explains instead of redirecting", async () => {
    const res = await handleFetch(new Request("https://daybot.test/auth/google/start"), { ...env, GOOGLE_CLIENT_ID: "" }, testDeps());
    expect(res.status).toBe(503);
    expect(await res.text()).toContain("GOOGLE_CLIENT_ID");
  });

  it("/setup without a session redirects to /login", async () => {
    const res = await handleFetch(new Request("https://daybot.test/setup"), env, testDeps());
    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toBe("/login");
  });

  it("session cookie: valid, tampered, expired", async () => {
    const now = new Date(NOW);
    const c = (await makeSessionCookie(env.SESSION_SECRET, "owner@example.com", now)).split(";")[0];
    const req = (cookie: string) => new Request("https://daybot.test/", { headers: { cookie } });
    expect(await readSession(env.SESSION_SECRET, req(c), now)).toEqual({ email: "owner@example.com" });
    expect(await readSession(env.SESSION_SECRET, req(c.slice(0, -2) + "xx"), now)).toBeNull();
    expect(await readSession(env.SESSION_SECRET, req(c), new Date(now.getTime() + 31 * 86400e3))).toBeNull();
  });
});
