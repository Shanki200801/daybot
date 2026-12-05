import { describe, expect, it } from "vitest";
import { decrypt, encrypt, hmac, redact, safeEqual } from "../src/core/crypto";
import { Store } from "../src/core/store";
import { testEnv } from "./helpers";

const env = testEnv();
const store = () => new Store(env.DB, env.APP_KEY);

describe("crypto", () => {
  it("round-trips and uses a fresh iv", async () => {
    const a = await encrypt(env.APP_KEY, "hello");
    const b = await encrypt(env.APP_KEY, "hello");
    expect(a.iv).not.toBe(b.iv);
    expect(await decrypt(env.APP_KEY, a.iv, a.data)).toBe("hello");
  });
  it("hmac is stable and safeEqual compares", async () => {
    expect(await hmac("k", "x")).toBe(await hmac("k", "x"));
    expect(safeEqual("abc", "abc")).toBe(true);
    expect(safeEqual("abc", "abd")).toBe(false);
    expect(safeEqual("abc", "ab")).toBe(false);
  });
  it("redacts raw and url-encoded secrets", () => {
    expect(redact("bot123:ABC failed", ["123:ABC"])).toBe("bot••• failed");
    expect(redact("u=123%3AABC", ["123:ABC", ""])).toBe("u=•••");
  });
});

describe("store", () => {
  it("settings get/set/getAll", async () => {
    const s = store();
    await s.set("m", "a", "1");
    await s.set("m", "a", "2");
    await s.set("m", "b", "3");
    expect(await s.get("m", "a")).toBe("2");
    expect(await s.get("m", "zz")).toBeNull();
    expect(await s.getAll("m")).toEqual({ a: "2", b: "3" });
  });
  it("secrets are encrypted at rest", async () => {
    const s = store();
    await s.setSecret("telegram.token", "123:SUPERSECRET");
    const row = await env.DB.prepare("SELECT * FROM secrets").first<Record<string, string>>();
    expect(JSON.stringify(row)).not.toContain("SUPERSECRET");
    expect(await s.getSecret("telegram.token")).toBe("123:SUPERSECRET");
    expect(await s.hasSecret("telegram.token")).toBe(true);
  });
  it("blank secret keeps the old one; delete removes it", async () => {
    const s = store();
    await s.setSecret("x", "keep");
    await s.setSecret("x", "");
    expect(await s.getSecret("x")).toBe("keep");
    await s.deleteSecret("x");
    expect(await s.getSecret("x")).toBeNull();
  });
  it("kv expires", async () => {
    const s = store();
    const t0 = new Date("2026-12-06T00:00:00Z");
    await s.kvPut("k", "v", 60, t0);
    expect(await s.kvGet("k", new Date(t0.getTime() + 59e3))).toBe("v");
    expect(await s.kvGet("k", new Date(t0.getTime() + 61e3))).toBeNull();
    await s.kvPut("forever", "v", null, t0);
    expect(await s.kvGet("forever", new Date("2030-01-01"))).toBe("v");
    await s.kvDelete("forever");
    expect(await s.kvGet("forever", t0)).toBeNull();
  });

  it("a secret that can't be decrypted (e.g. after APP_KEY rotation) reads as missing, not a crash", async () => {
    const env = testEnv();
    await env.DB.prepare("INSERT OR REPLACE INTO secrets (key, iv, data) VALUES ('stale', 'AAAAAAAAAAAAAAAA', 'AAAAAAAAAAAAAAAAAAAAAAAA')").run();
    expect(await new Store(env.DB, env.APP_KEY).getSecret("stale")).toBeNull();
  });
});
