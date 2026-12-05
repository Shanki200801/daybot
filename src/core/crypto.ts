/** Small WebCrypto helpers: AES-GCM secrets, HMAC, ids, redaction. */

const enc = new TextEncoder();
const dec = new TextDecoder();

export function b64u(bytes: Uint8Array): string {
  let s = "";
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export function fromB64(s: string): Uint8Array {
  const std = s.replace(/-/g, "+").replace(/_/g, "/");
  const bin = atob(std + "=".repeat((4 - (std.length % 4)) % 4));
  return Uint8Array.from(bin, (c) => c.charCodeAt(0));
}

/** base64url random id; [A-Za-z0-9_-] only. */
export function randomId(bytes = 16): string {
  return b64u(crypto.getRandomValues(new Uint8Array(bytes)));
}

export async function hmac(secret: string, data: string): Promise<string> {
  const key = await crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return b64u(new Uint8Array(await crypto.subtle.sign("HMAC", key, enc.encode(data))));
}

export function safeEqual(a: string, b: string): boolean {
  let diff = a.length ^ b.length;
  for (let i = 0; i < Math.max(a.length, b.length); i++) diff |= (a.charCodeAt(i) || 0) ^ (b.charCodeAt(i) || 0);
  return diff === 0;
}

const keyCache = new Map<string, Promise<CryptoKey>>();
function aesKey(appKeyB64: string): Promise<CryptoKey> {
  let k = keyCache.get(appKeyB64);
  if (!k) {
    const raw = fromB64(appKeyB64);
    if (raw.length !== 32) throw new Error("APP_KEY must be 32 bytes, base64");
    k = crypto.subtle.importKey("raw", raw, "AES-GCM", false, ["encrypt", "decrypt"]);
    keyCache.set(appKeyB64, k);
  }
  return k;
}

export async function encrypt(appKeyB64: string, plain: string): Promise<{ iv: string; data: string }> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const data = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, await aesKey(appKeyB64), enc.encode(plain));
  return { iv: b64u(iv), data: b64u(new Uint8Array(data)) };
}

export async function decrypt(appKeyB64: string, iv: string, data: string): Promise<string> {
  const out = await crypto.subtle.decrypt({ name: "AES-GCM", iv: fromB64(iv) }, await aesKey(appKeyB64), fromB64(data));
  return dec.decode(out);
}

/** Replace each non-empty secret (raw and URL-encoded) with "•••". */
export function redact(text: string, secrets: string[]): string {
  let out = text;
  for (const s of secrets) {
    if (!s) continue;
    out = out.split(s).join("•••").split(encodeURIComponent(s)).join("•••");
  }
  return out;
}
