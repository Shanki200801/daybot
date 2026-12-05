import type { Deps, Env } from "../env";
import { readSession } from "./session";

export const GOOGLE_AUTH = "https://accounts.google.com/o/oauth2/v2/auth";
export const GOOGLE_TOKEN = "https://oauth2.googleapis.com/token";
export const GOOGLE_USERINFO = "https://openidconnect.googleapis.com/v1/userinfo";
export const CALENDAR_SCOPE = "https://www.googleapis.com/auth/calendar.readonly";

/** A Google credential is no longer usable (revoked, expired refresh token). */
export class GoogleAuthError extends Error {}

export function authUrl(env: Env, redirect: string, state: string, opts: { calendar: boolean; loginHint?: string }): string {
  const u = new URL(GOOGLE_AUTH);
  u.searchParams.set("client_id", env.GOOGLE_CLIENT_ID);
  u.searchParams.set("redirect_uri", redirect);
  u.searchParams.set("response_type", "code");
  u.searchParams.set("scope", opts.calendar ? `openid email ${CALENDAR_SCOPE}` : "openid email");
  u.searchParams.set("state", state);
  if (opts.calendar) {
    u.searchParams.set("access_type", "offline");
    u.searchParams.set("prompt", "consent select_account");
  } else {
    u.searchParams.set("prompt", "select_account");
  }
  if (opts.loginHint) u.searchParams.set("login_hint", opts.loginHint);
  return u.toString();
}

async function tokenCall(env: Env, deps: Deps, params: Record<string, string>): Promise<Record<string, unknown>> {
  const res = await deps.fetch(GOOGLE_TOKEN, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ client_id: env.GOOGLE_CLIENT_ID, client_secret: env.GOOGLE_CLIENT_SECRET, ...params }),
  });
  let body: Record<string, unknown> = {};
  try { body = (await res.json()) as Record<string, unknown>; } catch { /* non-JSON */ }
  if (!res.ok || typeof body.access_token !== "string") {
    if (body.error === "invalid_grant") throw new GoogleAuthError("google: invalid_grant");
    throw new Error(`google token: HTTP ${res.status} ${typeof body.error === "string" ? body.error : ""}`.trim());
  }
  return body;
}

export async function exchangeCode(env: Env, deps: Deps, code: string, redirect: string): Promise<{ access_token: string; refresh_token?: string }> {
  const b = await tokenCall(env, deps, { code, redirect_uri: redirect, grant_type: "authorization_code" });
  return { access_token: b.access_token as string, refresh_token: typeof b.refresh_token === "string" ? b.refresh_token : undefined };
}

export async function refreshAccess(env: Env, deps: Deps, refreshToken: string): Promise<string> {
  return (await tokenCall(env, deps, { refresh_token: refreshToken, grant_type: "refresh_token" })).access_token as string;
}

export async function userEmail(deps: Deps, accessToken: string): Promise<{ email: string; verified: boolean }> {
  const res = await deps.fetch(GOOGLE_USERINFO, { headers: { authorization: `Bearer ${accessToken}` } });
  if (!res.ok) throw new Error(`google userinfo: HTTP ${res.status}`);
  const b = (await res.json()) as { email?: unknown; email_verified?: unknown };
  if (typeof b.email !== "string") throw new Error("google userinfo: no email");
  return { email: b.email, verified: b.email_verified === true || b.email_verified === "true" };
}

export const isOwner = (env: Env, email: string) => email.trim().toLowerCase() === env.OWNER_EMAIL.trim().toLowerCase();

export async function requireOwner(req: Request, env: Env, deps: Deps): Promise<{ email: string } | Response> {
  const s = await readSession(env.SESSION_SECRET, req, deps.now());
  if (s && isOwner(env, s.email)) return s;
  return new Response(null, { status: 302, headers: { location: "/login" } });
}
