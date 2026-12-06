import { iconAsset } from "./icons";
import { handleTelegramWebhook } from "../chat/telegram";
import { authUrl, exchangeCode, isOwner, requireOwner, userEmail } from "../auth/google";
import { clearSessionCookie, cookieValue, makeSessionCookie } from "../auth/session";
import { randomId, safeEqual } from "../core/crypto";
import { Store } from "../core/store";
import type { Deps, Env } from "../env";
import { page, redirect } from "./html";
import { getSetup, postSetup } from "./setup";
import { handleStudy } from "./study";

const STATE_COOKIE = "oauth_state";
const stateCookie = (v: string, maxAge: number) => `${STATE_COOKIE}=${v}; HttpOnly; Secure; SameSite=Lax; Path=/auth; Max-Age=${maxAge}`;

export async function handleFetch(req: Request, env: Env, deps: Deps): Promise<Response> {
  const url = new URL(req.url);
  const path = url.pathname;

  const icon = iconAsset(path, req.method);
  if (icon) return icon;
  if (path === "/health") return new Response("ok");

  if (path === "/tg/webhook" && req.method === "POST") return handleTelegramWebhook(req, env, deps);

  if (path === "/login") {
    return page("daybot: sign in", `<h1>daybot</h1><p><a class="btn" href="/auth/google/start">Sign in with Google</a></p>`);
  }

  if (path === "/auth/google/start") {
    if (!env.GOOGLE_CLIENT_ID || !env.GOOGLE_CLIENT_SECRET) {
      return page("daybot", `<h1>Google sign-in isn't set up yet</h1><p>Set the <code>GOOGLE_CLIENT_ID</code> and <code>GOOGLE_CLIENT_SECRET</code> secrets (see <a href="https://github.com/Shanki200801/daybot/blob/main/docs/setup-google.md">docs/setup-google.md</a>), then try again.</p>`, 503);
    }
    const calendar = url.searchParams.get("cal") === "1";
    if (calendar) {
      const owner = await requireOwner(req, env, deps);
      if (owner instanceof Response) return owner;
    }
    const state = calendar ? `cal:${randomId()}` : randomId();
    const loginHint = url.searchParams.get("hint") ?? undefined;
    return redirect(authUrl(env, `${url.origin}/auth/google/callback`, state, { calendar, loginHint }), [stateCookie(state, 600)]);
  }

  if (path === "/auth/google/callback") return callback(req, url, env, deps);

  if (path === "/logout") return redirect("/login", [clearSessionCookie()]);

  if (path === "/setup") return req.method === "POST" ? postSetup(req, env, deps) : getSetup(req, env, deps);

  if (path === "/study" || path.startsWith("/study/")) return handleStudy(req, env, deps);

  if (path === "/board" || path === "/") {
    const owner = await requireOwner(req, env, deps);
    if (owner instanceof Response) return owner;
    if (path === "/") return redirect("/setup");
    const boardUrl = ((await new Store(env.DB, env.APP_KEY).get("board", "url")) ?? "").trim().replace(/\/+$/, "");
    if (/^https?:\/\/[^\s"'<>]+$/.test(boardUrl)) return redirect(`${boardUrl}/all`);
    return page("daybot board", `<nav><a href="/setup">Setup</a></nav><h1>Board</h1><p class="muted">Set the Board URL on the setup page to link your board here.</p>`);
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
  try {
    if (state.startsWith("cal:")) return await calendarCallback(req, env, deps, code, redirectUri);
    return await signIn(env, deps, url, code, redirectUri);
  } catch (err) {
    console.log(`google callback: ${err instanceof Error ? err.message : String(err)}`);
    const back = state.startsWith("cal:") ? `<a href="/setup">Back to setup</a>` : `<a href="/login">Try again</a>`;
    return page("daybot", `<p>Google sign-in didn't complete. Try again in a moment. ${back}</p>`, 502, { "set-cookie": stateCookie("", 0) });
  }
}

async function signIn(env: Env, deps: Deps, url: URL, code: string, redirectUri: string): Promise<Response> {
  const tok = await exchangeCode(env, deps, code, redirectUri);
  const who = await userEmail(deps, tok.access_token);
  if (!who.verified || !isOwner(env, who.email)) {
    return page("daybot", "<h1>Not yours</h1><p>This daybot belongs to someone else.</p>", 403, { "set-cookie": stateCookie("", 0) });
  }

  const store = new Store(env.DB, env.APP_KEY);
  if (!(await store.get("core", "public_url"))) await store.set("core", "public_url", url.origin);
  return redirect("/setup", [await makeSessionCookie(env.SESSION_SECRET, who.email, deps.now()), stateCookie("", 0)]);
}

/** Connecting a calendar: any Google account, but only while the owner is signed in. */
async function calendarCallback(req: Request, env: Env, deps: Deps, code: string, redirectUri: string): Promise<Response> {
  const owner = await requireOwner(req, env, deps);
  if (owner instanceof Response) return owner;
  const tok = await exchangeCode(env, deps, code, redirectUri);
  if (!tok.refresh_token) return page("daybot", "<p>Google didn't grant offline access. <a href=\"/setup\">Back to setup</a> and try connecting again.</p>", 400);
  const who = await userEmail(deps, tok.access_token);
  const email = who.email.trim().toLowerCase();
  const store = new Store(env.DB, env.APP_KEY);
  await store.setSecret(`google.refresh.${email}`, tok.refresh_token);
  await env.DB.prepare(`INSERT INTO google_connections (email, label, calendars, status) VALUES (?, ?, '["primary"]', 'ok')
    ON CONFLICT(email) DO UPDATE SET status = 'ok'`).bind(email, email.split("@")[1] ?? email).run();
  const h = new Headers({ location: "/setup?saved=calendar" });
  h.append("set-cookie", stateCookie("", 0));
  return new Response(null, { status: 303, headers: h });
}
