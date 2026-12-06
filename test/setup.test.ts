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
    { key: "last_taken", label: "Last taken", type: "date" },
  ] },
];

async function cookie(at = NOW) { return (await makeSessionCookie(e.SESSION_SECRET, OWNER, at)).split(";")[0]; }
const withCookie = async (c?: string) => new Request("https://daybot.test/setup", { headers: { cookie: c ?? await cookie() } });

async function get(path = "/setup") {
  return getSetup(new Request(`https://daybot.test${path}`, { headers: { cookie: await cookie() } }), e, testDeps(), mods);
}

async function post(fields: Record<string, string>, opts: { csrf?: boolean; csrfFrom?: string; fetch?: typeof fetch } = {}) {
  const body = new URLSearchParams(fields);
  if (opts.csrf !== false) body.set("csrf", await csrfToken(e, await withCookie(opts.csrfFrom)));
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

describe("setup page safety", () => {
  it("saving a new timezone rebases today's daily run records", async () => {
    await e.DB.exec("DELETE FROM schedule_runs;");
    await e.DB.prepare("INSERT INTO schedule_runs (module, schedule, slot, at, done, attempts) VALUES ('digest', 'morning', '2026-12-06', 1, 1, 1)").run();
    expect((await post({ module: "core", timezone: "America/Los_Angeles" })).status).toBe(303); // 16:15 on 5 Dec there
    expect((await e.DB.prepare("SELECT COUNT(*) AS n FROM schedule_runs").first<{ n: number }>())?.n).toBe(0);
  });

  it("saving does not overwrite a value that changed since the page loaded; a value you edited is saved", async () => {
    await store().set("github", "personal_login", "alice");
    expect(await (await get()).text()).toContain('name="orig.personal_login" value="alice"');
    await store().set("github", "personal_login", "bob"); // e.g. the bot updated it meanwhile
    await post({ module: "github", enabled: "on", personal_login: "alice", "orig.personal_login": "alice" });
    expect(await store().get("github", "personal_login")).toBe("bob");
    await post({ module: "github", enabled: "on", personal_login: "carol", "orig.personal_login": "alice" });
    expect(await store().get("github", "personal_login")).toBe("carol");
  });

  it("date fields must be a real YYYY-MM-DD date", async () => {
    expect((await post({ module: "reminders", enabled: "on", last_taken: "2026-13-40" })).status).toBe(400);
    expect((await post({ module: "reminders", enabled: "on", last_taken: "3 Dec" })).status).toBe(400);
    expect((await post({ module: "reminders", enabled: "on", last_taken: "2026-12-03" })).status).toBe(303);
    expect(await store().get("reminders", "last_taken")).toBe("2026-12-03");
    expect(await (await get()).text()).toContain('type="date" name="last_taken"');
  });

  it("a saved secret can be removed", async () => {
    await store().setSecret("github.personal_token", "tok");
    expect(await (await get()).text()).toContain('name="clear.personal_token"');
    await post({ module: "github", enabled: "on", "clear.personal_token": "on" });
    expect(await store().hasSecret("github.personal_token")).toBe(false);
  });

  it("the form token is tied to the sign-in session: one from another session is refused", async () => {
    const other = await cookie(new Date("2026-12-01T00:00:00Z"));
    expect((await post({ module: "github", enabled: "on" }, { csrfFrom: other })).status).toBe(403);
  });
});
