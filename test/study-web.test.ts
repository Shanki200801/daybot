import { beforeEach, describe, expect, it } from "vitest";
import { makeSessionCookie } from "../src/auth/session";
import type { Lesson } from "../src/modules/study/types";
import { csrfToken } from "../src/web/csrf";
import { handleFetch } from "../src/web/routes";
import { handleStudy } from "../src/web/study";
import { fixedClock, testDeps, testEnv } from "./helpers";
import { fixtureLessons } from "./study-fixtures";

const e = testEnv();
const NOW = "2026-12-07T03:00:00Z"; // Mon 7 Dec, 08:30 IST
const deps = () => testDeps({ now: fixedClock(NOW) });
const FX = fixtureLessons();

const cookieFor = async (email = "owner@example.com") => (await makeSessionCookie(e.SESSION_SECRET, email, new Date(NOW))).split(";")[0]!;
async function get(path: string, lessons: readonly Lesson[] = FX, cookie?: string | null) {
  const headers: Record<string, string> = {};
  if (cookie !== null) headers.cookie = cookie ?? (await cookieFor());
  return handleStudy(new Request(`https://daybot.test${path}`, { headers }), e, deps(), lessons);
}
async function post(path: string, fields: Record<string, string>, opts: { csrf?: "none" | "other"; cookie?: string | null } = {}) {
  const cookie = opts.cookie === undefined ? await cookieFor() : opts.cookie;
  const body = new URLSearchParams(fields);
  if (opts.csrf !== "none") {
    const from = opts.csrf === "other" ? await cookieFor("someone@example.com") : cookie ?? "";
    body.set("csrf", await csrfToken(e, new Request("https://daybot.test/", { headers: { cookie: from } })));
  }
  const headers: Record<string, string> = { "content-type": "application/x-www-form-urlencoded" };
  if (cookie) headers.cookie = cookie;
  return handleStudy(new Request(`https://daybot.test${path}`, { method: "POST", body, headers }), e, deps(), FX);
}
const seed = (id: string, sentAt: number, date: string, status = "sent", due: string | null = null) =>
  e.DB.prepare("INSERT INTO study (id, sent_at, sent_date, status, due) VALUES (?, ?, ?, ?, ?)").bind(id, sentAt, date, status, due).run();
const row = (id: string) => e.DB.prepare("SELECT status, due FROM study WHERE id = ?").bind(id).first<{ status: string; due: string | null }>();

beforeEach(async () => {
  await e.DB.exec("DELETE FROM settings; DELETE FROM kv; DELETE FROM study;");
});

describe("study pages: owner only", () => {
  it("anonymous and non-owner requests go to /login", async () => {
    for (const path of ["/study", "/study/dsa-01"]) {
      for (const cookie of [null, await cookieFor("someone@example.com")]) {
        const r = await get(path, FX, cookie);
        expect(r.status, path).toBe(302);
        expect(r.headers.get("location")).toBe("/login");
      }
    }
    const p = await post("/study/dsa-01", { do: "got" }, { cookie: null, csrf: "none" });
    expect(p.status).toBe(302);
    expect(await row("dsa-01")).toBeNull();
  });

  it("is routed from the main fetch handler", async () => {
    for (const path of ["/study", "/study/dsa-01"]) {
      const r = await handleFetch(new Request(`https://daybot.test${path}`), e, deps());
      expect(r.status).toBe(302);
      expect(r.headers.get("location")).toBe("/login");
    }
  });
});

describe("study archive", () => {
  it("with no lessons it says so", async () => {
    const r = await get("/study", []);
    expect(r.status).toBe(200);
    expect(await r.text()).toContain("No lessons yet");
  });

  it("due reviews first, then delivered lessons newest first by date with status, then coming up", async () => {
    await seed("dsa-01", 1, "2026-12-05", "got");
    await seed("sd-01", 2, "2026-12-06", "again", "2026-12-07");
    const html = await (await get("/study")).text();
    const at = (s: string) => { const i = html.indexOf(s); expect(i, s).toBeGreaterThan(-1); return i; };
    expect(at("Due for review")).toBeLessThan(at("Delivered"));
    expect(at("Delivered")).toBeLessThan(at("Coming up"));
    expect(at("Sun 6 Dec")).toBeLessThan(at("Sat 5 Dec"));
    expect(html).toContain('href="/study/sd-01"');
    expect(html).toContain("Hash maps &amp; &lt;the&gt; two-sum pattern");
    expect(html).not.toContain("<the>");
    expect(html).toMatch(/Got it/);
    expect(html).toMatch(/Again/);
    expect(html.slice(at("Coming up"))).toContain("The Dynamo paper");
    expect(html.slice(at("Coming up"))).not.toContain("Caching");
  });

  it("isn't a third-party page: no scripts, images or stylesheets; strict CSP", async () => {
    const r = await get("/study");
    const html = await r.text();
    // Only same-site icon links are allowed.
    const rest = html.replace(/<link rel="(icon|apple-touch-icon)" href="\/[^"]*"[^>]*>/g, "");
    expect(rest).not.toMatch(/<(script|img|link|iframe)\b/i);
    expect(r.headers.get("content-security-policy")).toContain("img-src 'self'");
    expect(r.headers.get("content-security-policy")).toContain("default-src 'none'");
    expect(r.headers.get("x-frame-options")).toBe("DENY");
  });
});

describe("study lesson page", () => {
  it("renders the lesson, the question with a collapsed answer, reads, prev/next and CSRF forms", async () => {
    await seed("dsa-01", 1, "2026-12-05");
    await seed("sd-01", 2, "2026-12-06");
    const req = new Request("https://daybot.test/study/sd-01", { headers: { cookie: await cookieFor() } });
    const r = await handleStudy(req, e, deps(), FX);
    expect(r.status).toBe(200);
    const html = await r.text();
    expect(html).toContain("<h1>Caching: strategies and stampedes</h1>");
    expect(html).toContain("<h2>The idea</h2>");
    expect(html).toContain("<h3>Cache-aside</h3>");
    expect(html).toContain("What is a cache stampede and how do you prevent one?");
    expect(html).toMatch(/<details>\s*<summary>[^<]*<\/summary>[\s\S]*request coalescing[\s\S]*<\/details>/);
    expect(html).toContain('<a href="https://example.com/stampede" rel="noopener noreferrer" target="_blank">Stampedes</a>');
    expect(html).toContain('href="/study/dsa-01"'); // prev
    expect(html).toContain('href="/study/read-01"'); // next: first coming-up lesson
    const token = await csrfToken(e, req);
    expect(html).toContain(`<input type="hidden" name="csrf" value="${token}">`);
    expect(html).toContain('<button name="do" value="got"');
    expect(html).toContain('<button name="do" value="again"');
  });

  it("fenced code renders as a code block", async () => {
    const html = await (await get("/study/dsa-01")).text();
    expect(html).toContain('<pre><code class="language-ts">const seen = new Map&lt;number, number&gt;();');
  });

  it("an unknown lesson is a 404", async () => {
    for (const path of ["/study/nope-01", "/study/dsa-01/x", "/study/%3Cscript%3E"]) {
      const r = await get(path);
      expect(r.status, path).toBe(404);
      expect(await r.text()).not.toContain("<script>");
    }
  });

  it("escapes every lesson value and links only http(s)", async () => {
    const evil: Lesson = {
      id: "dsa-09", track: "dsa", num: 9, title: "<script>alert(1)</script>", summary: '"><img src=x onerror=alert(1)>',
      question: "<iframe src=//evil>", body: "## <b>x</b>\n\n<script>alert(2)</script>\n\n[x](javascript:alert(3))",
      answer: "<svg onload=alert(4)>",
      reads: [{ title: "<i>r</i>", url: "javascript:alert(5)" }, { title: "q", url: 'https://a.b/"onmouseover="alert(6)' }],
    };
    await seed("dsa-09", 1, "2026-12-06");
    for (const path of ["/study", "/study/dsa-09"]) {
      const html = await (await get(path, [evil])).text();
      expect(html, path).not.toMatch(/<(script|img|iframe|svg|b|i)\b/i);
      expect(html, path).not.toContain("javascript:");
      expect(html, path).not.toMatch(/"onmouseover/);
    }
  });
});

describe("study Got it / Again forms", () => {
  it("without a CSRF token, or with another session's, nothing changes (403)", async () => {
    expect((await post("/study/dsa-01", { do: "got" }, { csrf: "none" })).status).toBe(403);
    expect((await post("/study/dsa-01", { do: "got" }, { csrf: "other" })).status).toBe(403);
    expect(await row("dsa-01")).toBeNull();
  });

  it("Got it and Again update the lesson and redirect back", async () => {
    await seed("dsa-01", 1, "2026-12-06");
    const r = await post("/study/dsa-01", { do: "got" });
    expect(r.status).toBe(303);
    expect(r.headers.get("location")).toBe("/study/dsa-01");
    expect(await row("dsa-01")).toEqual({ status: "got", due: null });
    await post("/study/dsa-01", { do: "again" });
    expect(await row("dsa-01")).toEqual({ status: "again", due: "2026-12-10" });
    const html = await (await get("/study/dsa-01")).text();
    expect(html).toContain("Again on Thu 10 Dec");
  });

  it("a bad action is a 400; an unknown lesson a 404", async () => {
    expect((await post("/study/dsa-01", { do: "delete" })).status).toBe(400);
    expect((await post("/study/nope-01", { do: "got" })).status).toBe(404);
    expect(await row("dsa-01")).toBeNull();
  });
});
