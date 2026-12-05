import { beforeEach, describe, expect, it } from "vitest";
import { makeSessionCookie } from "../src/auth/session";
import { buildCtx } from "../src/core/ctx";
import type { Module } from "../src/core/module";
import { Store } from "../src/core/store";
import { csrfToken, getSetup, postSetup } from "../src/web/setup";
import { FakeTransport, fakeFetch, json, testDeps, testEnv } from "./helpers";

const e = testEnv();
const store = () => new Store(e.DB, e.APP_KEY);
const NOW = new Date("2026-12-06T00:15:00Z");
const OWNER = "owner@example.com";

const mods: Module[] = [
  { id: "github", title: "GitHub summary", enabledByDefault: true, settings: [
    { key: "personal_login", label: "Personal login", type: "text" },
    { key: "personal_token", label: "Personal token", type: "secret" },
  ] },
  { id: "reminders", title: "Reminders", enabledByDefault: true, settings: [
    { key: "b12_time", label: "B12 time", type: "time", default: "08:00" },
    { key: "b12_on", label: "B12", type: "toggle", default: "on" },
  ] },
];

async function cookie() { return (await makeSessionCookie(e.SESSION_SECRET, OWNER, NOW)).split(";")[0]; }

async function get(path = "/setup") {
  return getSetup(new Request(`https://daybot.test${path}`, { headers: { cookie: await cookie() } }), e, testDeps(), mods);
}

async function post(fields: Record<string, string>, opts: { csrf?: boolean; fetch?: typeof fetch } = {}) {
  const body = new URLSearchParams(fields);
  if (opts.csrf !== false) body.set("csrf", await csrfToken(e, OWNER));
  const req = new Request("https://daybot.test/setup", {
    method: "POST", body, headers: { cookie: await cookie(), "content-type": "application/x-www-form-urlencoded" },
  });
  return postSetup(req, e, testDeps(opts.fetch ? { fetch: opts.fetch } : {}), mods);
}

beforeEach(async () => {
  await e.DB.exec("DELETE FROM settings; DELETE FROM secrets; DELETE FROM kv;");
});

describe("setup page", () => {
  it("GET as owner lists every module title; anonymous is sent to /login", async () => {
    const html = await (await get()).text();
    for (const m of mods) expect(html).toContain(m.title);
    expect(html).toContain("Timezone");
    const anon = await getSetup(new Request("https://daybot.test/setup"), e, testDeps(), mods);
    expect(anon.status).toBe(302);
  });

  it("saving a secret never echoes it; a blank secret keeps the saved one", async () => {
    const r = await post({ module: "github", enabled: "on", personal_login: "Shanki200801", personal_token: "ghp_SECRETVALUE" });
    expect(r.status).toBe(303);
    expect(r.headers.get("location")).toBe("/setup?saved=github");
    const html = await (await get("/setup?saved=github")).text();
    expect(html).not.toContain("ghp_SECRETVALUE");
    expect(html).toContain("•••• saved");
    expect(html).toContain('value="Shanki200801"');

    await post({ module: "github", enabled: "on", personal_login: "Shanki200801", personal_token: "" });
    expect(await store().getSecret("github.personal_token")).toBe("ghp_SECRETVALUE");
  });

  it("POST without csrf is 403", async () => {
    const r = await post({ module: "github", personal_login: "x" }, { csrf: false });
    expect(r.status).toBe(403);
    expect(await store().get("github", "personal_login")).toBeNull();
  });

  it("toggles absent from the form become off", async () => {
    await post({ module: "reminders", b12_time: "08:30" });
    const ctx = await buildCtx(e, testDeps({ transport: new FakeTransport() }));
    expect(await ctx.enabled("reminders")).toBe(false);
    expect(await store().get("reminders", "b12_on")).toBe("off");
    expect(await store().get("reminders", "b12_time")).toBe("08:30");
  });

  it("rejects an invalid time and an invalid timezone", async () => {
    expect((await post({ module: "reminders", enabled: "on", b12_time: "8pm" })).status).toBe(400);
    expect((await post({ module: "core", timezone: "Mars/Olympus" })).status).toBe(400);
    expect((await post({ module: "core", timezone: "Europe/London" })).status).toBe(303);
    expect(await store().get("core", "timezone")).toBe("Europe/London");
  });

  it("connecting telegram shows the /start code to send", async () => {
    const tok = "123:abc";
    const base = `POST https://api.telegram.org/bot${tok}`;
    const f = fakeFetch({
      [`${base}/getMe`]: () => json({ ok: true, result: { username: "my_daybot" } }),
      [`${base}/setWebhook`]: () => json({ ok: true, result: true }),
      [`${base}/setMyCommands`]: () => json({ ok: true, result: true }),
    });
    const r = await post({ action: "telegram", token: tok }, { fetch: f });
    expect(r.status).toBe(303);
    const html = await (await get()).text();
    expect(html).toContain("@my_daybot");
    expect(html).toMatch(/\/start [A-Za-z0-9_-]{8}/);
    expect(html).not.toContain(tok);
  });
});
