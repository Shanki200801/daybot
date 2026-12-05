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
