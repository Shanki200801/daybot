import { b64u, fromB64, hmac, safeEqual } from "../core/crypto";

export const SESSION_COOKIE = "daybot_session";
const MAX_AGE = 30 * 86400;

export function cookieValue(req: Request, name: string): string | null {
  const raw = req.headers.get("cookie");
  if (!raw) return null;
  for (const part of raw.split(";")) {
    const i = part.indexOf("=");
    if (i > 0 && part.slice(0, i).trim() === name) return part.slice(i + 1).trim();
  }
  return null;
}

export async function makeSessionCookie(secret: string, email: string, now: Date): Promise<string> {
  const body = b64u(new TextEncoder().encode(JSON.stringify({ email, exp: now.getTime() + MAX_AGE * 1000 })));
  const sig = await hmac(secret, `session:${body}`);
  return `${SESSION_COOKIE}=${body}.${sig}; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=${MAX_AGE}`;
}

export const clearSessionCookie = () => `${SESSION_COOKIE}=; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=0`;

export async function readSession(secret: string, req: Request, now: Date): Promise<{ email: string } | null> {
  const v = cookieValue(req, SESSION_COOKIE);
  if (!v) return null;
  const dot = v.lastIndexOf(".");
  if (dot <= 0) return null;
  const body = v.slice(0, dot);
  if (!safeEqual(v.slice(dot + 1), await hmac(secret, `session:${body}`))) return null;
  try {
    const o = JSON.parse(new TextDecoder().decode(fromB64(body))) as { email?: unknown; exp?: unknown };
    if (typeof o.email !== "string" || typeof o.exp !== "number" || o.exp <= now.getTime()) return null;
    return { email: o.email };
  } catch {
    return null;
  }
}
