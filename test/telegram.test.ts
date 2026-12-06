import { beforeEach, describe, expect, it } from "vitest";
import { connectTelegram, handleTelegramWebhook } from "../src/chat/telegram";
import type { Module } from "../src/core/module";
import { Store } from "../src/core/store";
import { FakeTransport, fakeFetch, fixedClock, json, testDeps, testEnv } from "./helpers";

const e = testEnv();
const store = () => new Store(e.DB, e.APP_KEY);
const TOKEN = "123:abc";
const SECRET = "sec_1";
const T0 = "2026-12-06T00:15:00Z";

beforeEach(async () => {
  await e.DB.exec("DELETE FROM settings; DELETE FROM secrets; DELETE FROM kv;");
});

function tgApi(overrides: Record<string, (req: Request) => Response | Promise<Response>> = {}) {
  const base = `POST https://api.telegram.org/bot${TOKEN}`;
  return fakeFetch({
    [`${base}/getMe`]: () => json({ ok: true, result: { id: 1, username: "my_daybot" } }),
    [`${base}/setWebhook`]: () => json({ ok: true, result: true }),
    [`${base}/setMyCommands`]: () => json({ ok: true, result: true }),
    ...overrides,
  });
}

function update(text: string, chat = 42, secret = SECRET) {
  return new Request("https://daybot.test/tg/webhook", {
    method: "POST",
    headers: { "content-type": "application/json", "X-Telegram-Bot-Api-Secret-Token": secret },
    body: JSON.stringify({ update_id: 1, message: { message_id: 7, chat: { id: chat }, from: { id: chat, username: "me" }, text } }),
  });
}

function tap(data: string, chat = 42) {
  return new Request("https://daybot.test/tg/webhook", {
    method: "POST",
    headers: { "content-type": "application/json", "X-Telegram-Bot-Api-Secret-Token": SECRET },
    body: JSON.stringify({ update_id: 2, callback_query: { id: "cb1", from: { id: chat }, data, message: { message_id: 9, chat: { id: chat } } } }),
  });
}

async function seedSecrets() {
  await store().setSecret("telegram.token", TOKEN);
  await store().setSecret("telegram.webhook_secret", SECRET);
}

describe("connectTelegram", () => {
  it("validates the token, stores secrets and registers the webhook with secret_token", async () => {
    const f = tgApi();
    const r = await connectTelegram(e, testDeps({ fetch: f }), store(), TOKEN, "https://daybot.test");
    expect(r.username).toBe("my_daybot");
    expect(r.linkCode).toMatch(/^[A-Za-z0-9_-]{8}$/);
    expect(await store().getSecret("telegram.token")).toBe(TOKEN);
    const secret = await store().getSecret("telegram.webhook_secret");
    expect(secret).toMatch(/^[A-Za-z0-9_-]{32}$/);
    const hook = f.calls.find((c) => c.url.endsWith("/setWebhook"))!;
    const body = (await hook.json()) as { url: string; secret_token: string };
    expect(body.url).toBe("https://daybot.test/tg/webhook");
    expect(body.secret_token).toBe(secret);
    expect(await store().kvGet("tg:link", new Date(T0))).toBe(r.linkCode);
  });

  it("an invalid token throws and stores nothing", async () => {
    const f = tgApi({ [`POST https://api.telegram.org/bot${TOKEN}/getMe`]: () => json({ ok: false, description: "Unauthorized" }, 401) });
    await expect(connectTelegram(e, testDeps({ fetch: f }), store(), TOKEN, "https://daybot.test")).rejects.toThrow();
    expect(await store().hasSecret("telegram.token")).toBe(false);
    expect(await store().hasSecret("telegram.webhook_secret")).toBe(false);
  });
});

describe("webhook", () => {
  const lcRuns: string[] = [];
  const fakeMods: Module[] = [{
    id: "leetcode", title: "LeetCode", settings: [], enabledByDefault: true,
    commands: [{ name: "lc", description: "Today's LeetCode", run: async (_c, args) => { lcRuns.push(args); } }],
    actions: { done: async (_c, arg) => { lcRuns.push(`done:${arg}`); }, toast: async () => "yay" },
  }];

  async function hook(req: Request, t = new FakeTransport(), now = T0) {
    const res = await handleTelegramWebhook(req, e, testDeps({ transport: t, now: fixedClock(now) }), fakeMods);
    return { res, t };
  }

  async function link(chat = 42) {
    await seedSecrets();
    await store().kvPut("tg:link", "CODE1234", 600, new Date(T0));
    return hook(update("/start CODE1234", chat));
  }

  beforeEach(() => { lcRuns.length = 0; });

  it("wrong secret header: 200 and nothing happens", async () => {
    await seedSecrets();
    await store().kvPut("tg:link", "CODE1234", 600, new Date(T0));
    const { res, t } = await hook(update("/start CODE1234", 42, "nope"));
    expect(res.status).toBe(200);
    expect(t.sent).toEqual([]);
    expect(await store().get("telegram", "chat_id")).toBeNull();
  });

  it("/start with a wrong code does not link", async () => {
    await seedSecrets();
    await store().kvPut("tg:link", "CODE1234", 600, new Date(T0));
    await hook(update("/start WRONG"));
    expect(await store().get("telegram", "chat_id")).toBeNull();
  });

  it("/start after the code expired does not link", async () => {
    await seedSecrets();
    await store().kvPut("tg:link", "CODE1234", 600, new Date(T0));
    await hook(update("/start CODE1234"), new FakeTransport(), "2026-12-06T00:25:01Z");
    expect(await store().get("telegram", "chat_id")).toBeNull();
  });

  it("/start <code> links; a later /start from another chat is ignored", async () => {
    const { t } = await link(42);
    expect(await store().get("telegram", "chat_id")).toBe("42");
    expect(t.sent[0].text).toContain("Linked");
    expect(await store().kvGet("tg:link", new Date(T0))).toBeNull();

    await store().kvPut("tg:link", "CODE1234", 600, new Date(T0));
    const second = await hook(update("/start CODE1234", 99));
    expect(second.t.sent).toEqual([]);
    expect(await store().get("telegram", "chat_id")).toBe("42");
  });

  it("before linking, other messages are ignored", async () => {
    await seedSecrets();
    const { t } = await hook(update("/lc"));
    expect(lcRuns).toEqual([]);
    expect(t.sent).toEqual([]);
  });

  it("commands route to the module command", async () => {
    await link();
    await hook(update("/lc hard"));
    expect(lcRuns).toEqual(["hard"]);
  });

  it("actions route to module.actions and are acked", async () => {
    await link();
    const { t } = await hook(tap("a:leetcode:done:x:y"));
    expect(lcRuns).toEqual(["done:x:y"]);
    expect(t.acks).toHaveLength(1);
  });

  it("an action's returned text becomes the ack toast", async () => {
    await link();
    const { t } = await hook(tap("a:leetcode:toast:1"));
    expect(t.acks).toEqual(["yay"]);
  });

  it("/help lists commands; free text without a capture module points to /help", async () => {
    await link();
    const help = await hook(update("/help"));
    expect(help.t.sent[0].text).toContain("/lc");
    const txt = await hook(update("buy milk"));
    expect(txt.t.sent[0].text).toBe("I only understand commands right now. Send /help.");
  });
});
