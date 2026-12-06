import { describe, expect, it } from "vitest";
import { handleFetch } from "../src/web/routes";
import { testDeps, testEnv } from "./helpers";

describe("health", () => {
  it("GET /health returns 200 ok", async () => {
    const res = await handleFetch(new Request("https://daybot.test/health"), testEnv(), testDeps());
    expect(res.status).toBe(200);
    expect(await res.text()).toBe("ok");
  });
  it("unknown path is 404", async () => {
    const res = await handleFetch(new Request("https://daybot.test/nope"), testEnv(), testDeps());
    expect(res.status).toBe(404);
  });
});

describe("icons", () => {
  const get = (p: string) => handleFetch(new Request(`https://daybot.test${p}`), testEnv(), testDeps());
  it("serves the favicon and touch icon without sign-in, and links them from pages", async () => {
    expect((await get("/favicon.svg")).headers.get("content-type")).toBe("image/svg+xml");
    for (const p of ["/favicon.ico", "/apple-touch-icon.png"]) {
      const r = await get(p);
      expect(r.status).toBe(200);
      const b = new Uint8Array(await r.arrayBuffer());
      expect(String.fromCharCode(...b.slice(1, 4))).toBe("PNG");
    }
    const login = await (await get("/login")).text();
    expect(login).toContain('href="/favicon.svg"');
    expect(login).toContain('rel="apple-touch-icon"');
  });
});
