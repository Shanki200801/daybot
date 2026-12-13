import { describe, expect, it } from "vitest";
import { handleFetch } from "../src/web/routes";
import { handleStudy } from "../src/web/study";
import { fixedClock, testDeps, testEnv } from "./helpers";

const e = testEnv();
const NOW = "2026-12-07T03:00:00Z"; // Mon 7 Dec, 08:30 IST
const deps = () => testDeps({ now: fixedClock(NOW) });
const LIBRARY = "https://strata-learn.vercel.app/library";
const lessonUrl = (id: string) => `https://strata-learn.vercel.app/learn/${id}`;

const request = (path: string, method = "GET") => new Request(`https://daybot.test${path}`, { method });
const go = (path: string, method = "GET") => handleStudy(request(path, method));

describe("study pages redirect to Strata", () => {
  it("the library and its trailing-slash form go to Strata's library", () => {
    for (const path of ["/study", "/study/"]) {
      const r = go(path);
      expect(r.status, path).toBe(301);
      expect(r.headers.get("location"), path).toBe(LIBRARY);
    }
  });

  it("a lesson id goes to the same lesson on Strata", () => {
    const r = go("/study/dsa-01");
    expect(r.status).toBe(301);
    expect(r.headers.get("location")).toBe(lessonUrl("dsa-01"));
    expect(go("/study/read-01/").headers.get("location")).toBe(lessonUrl("read-01"));
  });

  it("junk and malformed ids go to the library", () => {
    const junk = ["/study/%E0%A4", "/study/DSA-01", "/study/dsa", "/study/dsa-01/x", "/study/%3Cscript%3E", "/study/../x", "/study/..%2fx"];
    for (const path of junk) {
      const r = go(path);
      expect(r.status, path).toBe(301);
      expect(r.headers.get("location"), path).toBe(LIBRARY);
    }
  });

  it("only GET and HEAD are allowed", () => {
    for (const method of ["POST", "PUT", "DELETE", "PATCH"]) {
      const r = go("/study/dsa-01", method);
      expect(r.status, method).toBe(405);
      expect(r.headers.get("allow"), method).toBe("GET, HEAD");
    }
  });

  it("HEAD works like GET", () => {
    for (const path of ["/study", "/study/dsa-01"]) {
      const head = go(path, "HEAD");
      const get = go(path);
      expect(head.status, path).toBe(301);
      expect(head.headers.get("location"), path).toBe(get.headers.get("location"));
    }
  });

  it("is routed from the main fetch handler", async () => {
    const expected: Record<string, string> = { "/study": LIBRARY, "/study/sd-01": lessonUrl("sd-01") };
    for (const [path, location] of Object.entries(expected)) {
      const r = await handleFetch(request(path), e, deps());
      expect(r.status, path).toBe(301);
      expect(r.headers.get("location"), path).toBe(location);
    }
  });
});
