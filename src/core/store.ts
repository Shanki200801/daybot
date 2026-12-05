import { decrypt, encrypt } from "./crypto";

/** Settings, encrypted secrets and a small TTL key-value store, all in D1. */
export class Store {
  constructor(private readonly db: D1Database, private readonly appKey: string) {}

  async get(module: string, key: string): Promise<string | null> {
    const r = await this.db.prepare("SELECT value FROM settings WHERE module = ? AND key = ?").bind(module, key).first<{ value: string }>();
    return r?.value ?? null;
  }

  async getAll(module: string): Promise<Record<string, string>> {
    const { results } = await this.db.prepare("SELECT key, value FROM settings WHERE module = ?").bind(module).all<{ key: string; value: string }>();
    return Object.fromEntries(results.map((r) => [r.key, r.value]));
  }

  async set(module: string, key: string, value: string): Promise<void> {
    await this.db.prepare("INSERT INTO settings (module, key, value) VALUES (?, ?, ?) ON CONFLICT(module, key) DO UPDATE SET value = excluded.value")
      .bind(module, key, value).run();
  }

  async getSecret(key: string): Promise<string | null> {
    const r = await this.db.prepare("SELECT iv, data FROM secrets WHERE key = ?").bind(key).first<{ iv: string; data: string }>();
    if (!r) return null;
    try {
      return await decrypt(this.appKey, r.iv, r.data);
    } catch {
      // Encrypted under another APP_KEY, or corrupted: treat as missing so the owner re-enters it.
      console.log(`secret ${key} could not be decrypted; treating it as missing`);
      return null;
    }
  }

  /** An empty value is ignored, so a blank form field never wipes a saved secret. */
  async setSecret(key: string, value: string): Promise<void> {
    if (!value) return;
    const { iv, data } = await encrypt(this.appKey, value);
    await this.db.prepare("INSERT INTO secrets (key, iv, data) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET iv = excluded.iv, data = excluded.data")
      .bind(key, iv, data).run();
  }

  async deleteSecret(key: string): Promise<void> {
    await this.db.prepare("DELETE FROM secrets WHERE key = ?").bind(key).run();
  }

  async hasSecret(key: string): Promise<boolean> {
    return !!(await this.db.prepare("SELECT 1 AS x FROM secrets WHERE key = ?").bind(key).first());
  }

  async kvGet(key: string, now: Date): Promise<string | null> {
    const r = await this.db.prepare("SELECT value, expires_at FROM kv WHERE key = ?").bind(key).first<{ value: string; expires_at: number | null }>();
    if (!r) return null;
    if (r.expires_at !== null && r.expires_at <= now.getTime()) return null;
    return r.value;
  }

  async kvPut(key: string, value: string, ttlSec: number | null, now: Date): Promise<void> {
    const exp = ttlSec === null ? null : now.getTime() + ttlSec * 1000;
    await this.db.prepare("INSERT INTO kv (key, value, expires_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, expires_at = excluded.expires_at")
      .bind(key, value, exp).run();
  }

  async kvDelete(key: string): Promise<void> {
    await this.db.prepare("DELETE FROM kv WHERE key = ?").bind(key).run();
  }
}
