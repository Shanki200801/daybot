/** CSRF tokens bound to the sign-in session cookie (same scheme as board): they change with every sign-in and die with the session. */
import { cookieValue, SESSION_COOKIE } from "../auth/session";
import { hmac, safeEqual } from "../core/crypto";
import type { Env } from "../env";
import { esc } from "./html";

export const csrfToken = (env: Env, req: Request): Promise<string> => hmac(env.SESSION_SECRET, `csrf:${cookieValue(req, SESSION_COOKIE) ?? ""}`);

export async function csrfOk(env: Env, req: Request, token: string | null | undefined): Promise<boolean> {
  return !!token && safeEqual(token, await csrfToken(env, req));
}

/** The hidden form field carrying the token. */
export const csrfField = async (env: Env, req: Request): Promise<string> => `<input type="hidden" name="csrf" value="${esc(await csrfToken(env, req))}">`;
