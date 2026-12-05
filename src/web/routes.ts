import { handleTelegramWebhook } from "../chat/telegram";
import { authUrl, exchangeCode, isOwner, requireOwner, userEmail } from "../auth/google";
import { clearSessionCookie, cookieValue, makeSessionCookie } from "../auth/session";
import { randomId, safeEqual } from "../core/crypto";
import { Store } from "../core/store";
import type { Deps, Env } from "../env";
import { page, redirect } from "./html";
import { getSetup, postSetup } from "./setup";

const STATE_COOKIE = "oauth_state";
const stateCookie = (v: string, maxAge: number) => `${STATE_COOKIE}=${v}; HttpOnly; Secure; SameSite=Lax; Path=/auth; Max-Age=${maxAge}`;

export async function handleFetch(req: Request, env: Env, deps: Deps): Promise<Response> {
  const url = new URL(req.url);
  const path = url.pathname;

  if (path === "/health") return new Response("ok");

  if (path === "/tg/webhook" && req.method === "POST") return handleTelegramWebhook(req, env, deps);

  if (path === "/login") {
    return page("daybot: sign in", `<h1>daybot</h1><p><a class="btn" href="/auth/google/start">Sign in with Google</a></p>`);
  }

  if (path === "/auth/google/start") {
    const state = randomId();
    return redirect(authUrl(env, `${url.origin}/auth/google/callback`, state, { calendar: false }), [stateCookie(state, 600)]);
  }

  if (path === "/auth/google/callback") return callback(req, url, env, deps);

  if (path === "/logout") return redirect("/login", [clearSessionCookie()]);

  if (path === "/setup") return req.method === "POST" ? postSetup(req, env, deps) : getSetup(req, env, deps);

  if (path === "/board" || path === "/") {
    const owner = await requireOwner(req, env, deps);
    if (owner instanceof Response) return owner;
    if (path === "/") return redirect("/setup");
    return page("daybot board", `<nav><a href="/setup">Setup</a></nav><h1>Board</h1><p class="muted">The idea board arrives in the next release.</p>`);
  }

  return new Response("Not found", { status: 404 });
}

async function callback(req: Request, url: URL, env: Env, deps: Deps): Promise<Response> {
  const state = url.searchParams.get("state") ?? "";
  const expected = cookieValue(req, STATE_COOKIE) ?? "";
  if (!state || !expected || !safeEqual(state, expected)) return page("daybot", "<p>Sign-in expired or was tampered with. <a href=\"/login\">Try again</a>.</p>", 400);
  const code = url.searchParams.get("code");
  if (!code) return page("daybot", "<p>Sign-in was cancelled. <a href=\"/login\">Try again</a>.</p>", 400);

  const redirectUri = `${url.origin}/auth/google/callback`;
  const tok = await exchangeCode(env, deps, code, redirectUri);
  const who = await userEmail(deps, tok.access_token);
  if (!who.verified || !isOwner(env, who.email)) {
    return page("daybot", "<h1>Not yours</h1><p>This daybot belongs to someone else.</p>", 403, { "set-cookie": stateCookie("", 0) });
  }

  const store = new Store(env.DB, env.APP_KEY);
  if (!(await store.get("core", "public_url"))) await store.set("core", "public_url", url.origin);
  return redirect("/setup", [await makeSessionCookie(env.SESSION_SECRET, who.email, deps.now()), stateCookie("", 0)]);
}
