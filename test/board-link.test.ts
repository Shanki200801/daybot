import { describe, expect, it } from "vitest";
import { makeSessionCookie } from "../src/auth/session";
import { Store } from "../src/core/store";
import { handleFetch } from "../src/web/routes";
import { fixedClock, testDeps, testEnv } from "./helpers";

const NOW = "2026-12-06T12:00:00Z";
const e = testEnv();
const deps = () => ({ ...testDeps(), now: fixedClock(NOW) });
const cookie = async () => (await makeSessionCookie(e.SESSION_SECRET, "owner@example.com", new Date(NOW))).split(";")[0]!;
const get = async (c?: string) => handleFetch(new Request("https://daybot.test/board", { headers: c ? { cookie: c } : {} }), e, deps());

describe("/board link", () => {
  it("needs the owner", async () => {
    expect((await get()).status).not.toBe(200);
    expect((await get()).headers.get("location") ?? "").not.toContain("board.example");
  });
  it("without a Board URL, explains how to set one", async () => {
    await new Store(e.DB, e.APP_KEY).set("board", "url", "");
    const r = await get(await cookie());
    expect(r.status).toBe(200);
    expect(await r.text()).toContain("Set the Board URL");
  });
  it("redirects to the board's All view", async () => {
    await new Store(e.DB, e.APP_KEY).set("board", "url", "https://board.example.workers.dev/");
    const r = await get(await cookie());
    expect(r.status).toBe(302);
    expect(r.headers.get("location")).toBe("https://board.example.workers.dev/all");
  });
  it("ignores a URL that isn't http(s)", async () => {
    await new Store(e.DB, e.APP_KEY).set("board", "url", "javascript:alert(1)");
    const r = await get(await cookie());
    expect(r.status).toBe(200);
  });
});
