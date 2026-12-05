# daybot Bot (skeleton + modules) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A self-hostable Cloudflare Worker that runs the owner's Telegram bot: Google sign-in (owner only), a setup page, Telegram linking, a minute scheduler, and the modules:
- reminders (B12)
- leetcode
- github + AI summary
- calendar (Google + iCal)
- the 05:45 digest

The board and capture come in a separate plan.

**Architecture:**
- One Worker with two entry points:
  - `fetch` serves the web pages, OAuth and the Telegram webhook.
  - `scheduled` runs on an every-minute cron.
- Features are `Module`s that declare settings, schedules, commands, actions and digest sections. The core wires them to D1, encrypted secrets, a `Transport` (tgnotify) and a clock.
- All outbound HTTP goes through `deps.fetch`, and all chat goes through `deps.transport`. Tests inject fakes, so they never touch the network.

**Tech Stack:**
- TypeScript (strict) on Cloudflare Workers, D1, Cron Triggers
- `tgnotify@github:Shanki200801/tgnotify#v0.2.0` (`tgnotify/core`, `tgnotify/telegram`, `tgnotify/router`)
- Vitest with `@cloudflare/vitest-pool-workers` (Miniflare D1)
- wrangler 4.x

**Spec:** `docs/superpowers/specs/2026-12-06-daybot-design.md` (approved). §5.2, §12 and §13 are binding.

## Global Constraints

- Free tier only:
  - Cloudflare Workers + D1 + one Cron Trigger `* * * * *`
  - GitHub Models
  - Google Calendar API
- One owner per deployment. Sign-in is refused for any email except `OWNER_EMAIL` (case-insensitive).
- Deploy-time secrets/vars (never in the repo):
  - `OWNER_EMAIL`, `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`
  - `APP_KEY` (base64, 32 bytes, AES-GCM key)
  - `SESSION_SECRET` (≥ 32 chars)
  - `PUBLIC_URL` (optional; otherwise the origin of the first signed-in request is stored)
- Secrets entered on the setup page are AES-GCM encrypted in D1 and **write-only**: shown as `••••` and never rendered back.
- Never log or return tokens. Errors shown to the owner pass through `redact()`.
- Default timezone `Asia/Kolkata`. Defaults:
  - **digest 05:45**
  - B12 every **4** days, due **09:00**, nag **20:00**
  - meeting ping **10** min before
- One active chat platform (Telegram). Modules never import `tgnotify/telegram`; only `src/chat/` does.
- Exactly one card per captured message. Capture is in the board plan; this plan only routes text to a placeholder reply.
- Commit as the personal account: `git-personal && git …` in the same shell call. No Co-Authored-By / Claude-Session trailers. The owner allows pushing to `main`.
- Dependencies stay minimal: `tgnotify` at runtime, plus wrangler / vitest / pool-workers / typescript / workers-types for dev. No web framework.

## Review Focus

1. **A cron minute is skipped or runs twice** (Cloudflare retries or delays). A daily `at` schedule must still fire once that day, and never twice. Test in Task 5.
2. **A stale or revoked Google refresh token, or a 401 from GitHub/Models.** The digest still goes out with a one-line "reconnect in setup" note, and no other section is lost. Test in Task 13.
3. **"Yesterday" in IST** for an event at 23:50 IST (18:20 UTC) and one at 00:10 IST (18:40 UTC the previous day). Each is counted on its IST day. Test in Task 2 and Task 10.
4. **A webhook from the right bot but the wrong chat, or `/start` with a wrong or expired link code.** It is ignored, and the chat is never re-locked. Test in Task 6.
5. **Setup form resubmitted with a blank secret field.** The existing secret is kept, not wiped. Test in Task 7.

---

## File Structure

```
wrangler.jsonc               Worker, D1 binding DB, cron, vars
migrations/0001_init.sql     schema
src/index.ts                 export default { fetch, scheduled }
src/env.ts                   Env, Deps, defaultDeps()
src/core/time.ts             tz helpers
src/core/crypto.ts           AES-GCM secrets, HMAC, random ids
src/core/store.ts            settings/secrets/kv over D1
src/core/module.ts           Module, FieldSpec, Schedule, Ctx types
src/core/registry.ts         ordered module list
src/core/scheduler.ts        runDue()
src/core/ctx.ts              buildCtx()
src/auth/session.ts          signed cookie session
src/auth/google.ts           OAuth URLs, code exchange, userinfo, refresh
src/chat/telegram.ts         transport from settings, linking, webhook handler
src/web/html.ts              layout + escape
src/web/setup.ts             GET/POST /setup
src/web/routes.ts            fetch dispatcher
src/ai/models.ts             GitHub Models client
src/modules/reminders.ts
src/modules/leetcode.ts
src/modules/github.ts
src/modules/calendar/google.ts
src/modules/calendar/ical.ts
src/modules/calendar/index.ts
src/modules/digest.ts
test/helpers.ts              FakeTransport, fakeFetch, makeEnv, fixedClock
test/*.test.ts
docs/setup-google.md, docs/setup-github.md, README.md
```

---

### Task 1: Scaffold, schema, test harness

**Files:**
- Create:
  - `package.json`, `tsconfig.json`, `wrangler.jsonc`, `vitest.config.ts`
  - `migrations/0001_init.sql`
  - `src/env.ts`, `src/index.ts`, `src/web/routes.ts`
  - `test/helpers.ts`
- Test: `test/health.test.ts`

**Interfaces:**
- Produces:

  ```ts
  // src/env.ts
  export interface Env { DB: D1Database; OWNER_EMAIL: string; GOOGLE_CLIENT_ID: string; GOOGLE_CLIENT_SECRET: string;
    APP_KEY: string; SESSION_SECRET: string; PUBLIC_URL?: string }
  export interface Deps { fetch: typeof fetch; now: () => Date; transport?: import("tgnotify/core").Transport }
  export const defaultDeps: () => Deps;   // { fetch: globalThis.fetch.bind(globalThis), now: () => new Date() }
  // src/web/routes.ts
  export function handleFetch(req: Request, env: Env, deps: Deps): Promise<Response>;
  // test/helpers.ts
  export class FakeTransport implements Transport { sent: OutMessage[]; edits: {ref: MessageRef; msg: OutMessage}[]; acks: string[] }
  export function fakeFetch(routes: Record<string, (req: Request) => Response | Promise<Response>>): typeof fetch & { calls: Request[] }
  //   key = "METHOD https://host/path" (query ignored); unmatched → throws
  export function fixedClock(iso: string): () => Date;
  export function testEnv(): Env;  // env from cloudflare:test with test secrets filled
  ```

- Schema in `migrations/0001_init.sql`:

  ```sql
  CREATE TABLE settings (module TEXT, key TEXT, value TEXT, PRIMARY KEY(module, key));
  CREATE TABLE secrets (key TEXT PRIMARY KEY, iv TEXT NOT NULL, data TEXT NOT NULL);
  CREATE TABLE kv (key TEXT PRIMARY KEY, value TEXT NOT NULL, expires_at INTEGER);
  CREATE TABLE schedule_runs (module TEXT, schedule TEXT, slot TEXT, at INTEGER, PRIMARY KEY(module, schedule, slot));
  CREATE TABLE google_connections (email TEXT PRIMARY KEY, label TEXT NOT NULL, calendars TEXT NOT NULL DEFAULT '["primary"]', status TEXT NOT NULL DEFAULT 'ok');
  ```

- `wrangler.jsonc`:
  - `name: "daybot"`, `main: "src/index.ts"`, a recent `compatibility_date`
  - `d1_databases: [{ binding: "DB", database_name: "daybot", database_id: "<set on deploy>", migrations_dir: "migrations" }]`
  - `triggers: { crons: ["* * * * *"] }`

- [ ] **Step 1: Install and write the failing test.**
  - Run `npm i tgnotify@github:Shanki200801/tgnotify#v0.2.0` and `npm i -D wrangler vitest @cloudflare/vitest-pool-workers @cloudflare/workers-types typescript`.
  - `vitest.config.ts` uses the pool-workers config and applies D1 migrations before tests: read them with `readD1Migrations` and apply them in a setup file with `applyD1Migrations`. Follow the installed pool-workers README if the API differs.
  - Test `GET /health returns 200 "ok"`.
- [ ] **Step 2: Run `npx vitest run`.** Expected: FAIL, `handleFetch` not found.
- [ ] **Step 3: Implement.**
  - `src/index.ts`: `fetch` → `handleFetch(req, env, defaultDeps())`; `scheduled` → a no-op for now.
  - `routes.ts`: `/health` → `200 ok`, anything else → `404`.
- [ ] **Step 4: Run `npx vitest run` and `npx tsc --noEmit`.** Expected: PASS, no type errors.
- [ ] **Step 5: Commit.** `chore: scaffold worker, schema, test harness`

---

### Task 2: Time helpers

**Files:** Create `src/core/time.ts`. Test: `test/time.test.ts`.

**Interfaces:**
- Produces:

  ```ts
  export function localParts(d: Date, tz: string): { date: string; time: string; weekday: number }  // "2026-12-06", "05:45", 0=Sun
  export function localDayRange(date: string, tz: string): { start: Date; end: Date }   // [00:00, next 00:00) local, as UTC instants
  export function addDays(date: string, n: number): string;                             // "2026-12-06" + -1 → "2026-12-05"
  export function daysBetween(a: string, b: string): number;                            // b - a in whole days
  ```

  Use `Intl.DateTimeFormat(…, { timeZone })` with `formatToParts`. To find the UTC instant of a local midnight, compute the zone offset at that instant. That handles non-IST zones with DST too.

- [ ] **Step 1: Write the failing tests.**
  - `localParts(new Date("2026-12-05T18:20:00Z"), "Asia/Kolkata")` → `{date:"2026-12-05", time:"23:50"}`.
  - `localParts(new Date("2026-12-05T18:40:00Z"), "Asia/Kolkata").date === "2026-12-06"`.
  - `localDayRange("2026-12-05","Asia/Kolkata")` → start `2026-12-04T18:30:00Z`, end `2026-12-05T18:30:00Z`.
  - DST check: `localDayRange("2026-03-08","America/New_York").end - start === 23h`.
  - `addDays("2026-03-01",-1) === "2026-02-28"`; `daysBetween("2026-12-02","2026-12-06") === 4`.
- [ ] **Step 2: Run the tests.** Expected: FAIL, module missing.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run the tests.** Expected: PASS.
- [ ] **Step 5: Commit.** `feat: timezone helpers`

---

### Task 3: Crypto + store

**Files:**
- Create: `src/core/crypto.ts`, `src/core/store.ts`
- Test: `test/store.test.ts`

**Interfaces:**
- Produces:

  ```ts
  // crypto.ts
  export function randomId(bytes?: number): string;                       // base64url, default 16 bytes
  export async function hmac(secret: string, data: string): Promise<string>;  // base64url HMAC-SHA256
  export function safeEqual(a: string, b: string): boolean;
  export async function encrypt(appKeyB64: string, plain: string): Promise<{ iv: string; data: string }>;
  export async function decrypt(appKeyB64: string, iv: string, data: string): Promise<string>;
  export function redact(text: string, secrets: string[]): string;        // replaces each non-empty secret (and encodeURIComponent form) with "•••"
  // store.ts
  export class Store {
    constructor(db: D1Database, appKey: string);
    get(module: string, key: string): Promise<string | null>;
    getAll(module: string): Promise<Record<string, string>>;
    set(module: string, key: string, value: string): Promise<void>;
    getSecret(key: string): Promise<string | null>;
    setSecret(key: string, value: string): Promise<void>;   // value "" → no-op (Review Focus 5)
    deleteSecret(key: string): Promise<void>;
    hasSecret(key: string): Promise<boolean>;
    kvGet(key: string, now: Date): Promise<string | null>;  // expired → null
    kvPut(key: string, value: string, ttlSec: number | null, now: Date): Promise<void>;
    kvDelete(key: string): Promise<void>;
  }
  ```

- [ ] **Step 1: Write the failing tests.**
  - Encrypt/decrypt round-trip. Two encryptions of the same plaintext have different `iv`.
  - `secrets` table rows never contain the plaintext.
  - `setSecret("x","")` keeps the old value.
  - kv TTL expiry using a fixed clock.
  - `redact("bot123:ABC failed", ["123:ABC"])` → `"bot••• failed"`.
- [ ] **Step 2: Run the tests.** Expected: FAIL.
- [ ] **Step 3: Implement** with WebCrypto AES-GCM (12-byte iv) and HMAC-SHA256.
- [ ] **Step 4: Run the tests.** Expected: PASS.
- [ ] **Step 5: Commit.** `feat: encrypted settings store`

---

### Task 4: Session + Google sign-in (owner only)

**Files:**
- Create: `src/auth/session.ts`, `src/auth/google.ts`
- Modify: `src/web/routes.ts`
- Test: `test/auth.test.ts`

**Interfaces:**
- Consumes: `Store`, `hmac`, `safeEqual`, `randomId` (Task 3).
- Produces:

  ```ts
  // session.ts
  export async function makeSessionCookie(secret: string, email: string, now: Date): Promise<string>;  // "daybot_session=<b64u(json{email,exp})>.<hmac>; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=2592000"
  export async function readSession(secret: string, req: Request, now: Date): Promise<{ email: string } | null>;
  // google.ts
  export const GOOGLE_AUTH = "https://accounts.google.com/o/oauth2/v2/auth";
  export const GOOGLE_TOKEN = "https://oauth2.googleapis.com/token";
  export const GOOGLE_USERINFO = "https://openidconnect.googleapis.com/v1/userinfo";
  export function authUrl(env: Env, redirect: string, state: string, opts: { calendar: boolean; loginHint?: string }): string;
  export async function exchangeCode(env: Env, deps: Deps, code: string, redirect: string): Promise<{ access_token: string; refresh_token?: string }>;
  export async function userEmail(deps: Deps, accessToken: string): Promise<{ email: string; verified: boolean }>;
  export async function refreshAccess(env: Env, deps: Deps, refreshToken: string): Promise<string>;  // throws GoogleAuthError on invalid_grant
  export class GoogleAuthError extends Error {}
  export async function requireOwner(req: Request, env: Env, deps: Deps): Promise<{ email: string } | Response>; // Response = 302 /login
  ```

- Routes:
  - `GET /login` → a page with a "Sign in with Google" link to `/auth/google/start`.
  - `GET /auth/google/start` → sets the `oauth_state` cookie (10 min) and redirects (302) to `authUrl` with scope `openid email`.
  - `GET /auth/google/callback?code&state` → checks the state matches the cookie (else 400), exchanges the code, then calls userinfo.
    - Email equals `OWNER_EMAIL` (case-insensitive) and is verified → set the session cookie and store `core.public_url` = origin if not set, then 302 `/setup`.
    - Otherwise → 403 page "This daybot belongs to someone else."
  - `GET /logout` clears the cookie.
  - `/setup` and `/board` require the owner.
- Redirect URI: `${origin}/auth/google/callback`. Calendar connections reuse it, with `state` prefixed `cal:` (Task 12).

- [ ] **Step 1: Write the failing tests.** All Google calls go through `fakeFetch`.
  - Owner email (in different case) → 302 `/setup` with `daybot_session` set.
  - Another email → 403, no session cookie.
  - Unverified email → 403.
  - Mismatched state → 400.
  - `/setup` without a session → 302 `/login`.
  - A tampered session cookie → treated as no session.
  - An expired session (clock +31 days) → treated as no session.
- [ ] **Step 2: Run the tests.** Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run the tests.** Expected: PASS.
- [ ] **Step 5: Commit.** `feat: owner-only google sign-in`

---

### Task 5: Module contract, registry, scheduler, ctx

**Files:**
- Create:
  - `src/core/module.ts`, `src/core/registry.ts`, `src/core/scheduler.ts`, `src/core/ctx.ts`
  - `src/chat/telegram.ts` (only `transportFor` in this task)
- Modify: `src/index.ts` (`scheduled` → `runDue`)
- Test: `test/scheduler.test.ts`

**Interfaces:**
- Produces:

  ```ts
  // module.ts
  export type FieldSpec =
    | { key: string; label: string; type: "text" | "time" | "number" | "url" | "textarea"; default?: string; help?: string }
    | { key: string; label: string; type: "secret"; help?: string }                    // stored via Store.setSecret(`${module}.${key}`)
    | { key: string; label: string; type: "toggle"; default?: "on" | "off" }
    | { key: string; label: string; type: "select"; options: string[]; default?: string };
  export interface Schedule { id: string; at?: (ctx: Ctx) => string | null; every?: number }   // at = "HH:MM" local daily; every = minutes
  export interface CommandSpec { name: string; description: string; run: (ctx: Ctx, args: string) => Promise<void> }
  export interface Section { heading: string; lines: string[]; buttons?: OutButton[][] }
  export interface Module {
    id: string; title: string; settings: FieldSpec[]; enabledByDefault: boolean;
    schedules?: Schedule[]; runSchedule?: (ctx: Ctx, scheduleId: string) => Promise<void>;
    commands?: CommandSpec[];
    actions?: Record<string, (ctx: Ctx, arg: string, inc: Incoming) => Promise<void>>; // button action "<module>:<name>:<arg>"
    onText?: (ctx: Ctx, text: string) => Promise<void>;
    digest?: (ctx: Ctx) => Promise<Section | Section[] | null>;
  }
  export interface Ctx {
    env: Env; deps: Deps; store: Store; tz: string; now: Date; local: { date: string; time: string };
    transport: Transport; setting(module: string, key: string): Promise<string>;   // falls back to the FieldSpec default, then ""
    enabled(moduleId: string): Promise<boolean>; ai: Ai; log(msg: string): void;    // log redacts known secrets
  }
  // registry.ts
  export const modules: Module[];                       // order = digest order: github, leetcode, calendar, reminders, digest
  export function moduleById(id: string): Module | undefined;
  // ctx.ts
  export async function buildCtx(env: Env, deps: Deps): Promise<Ctx>;   // tz from core.timezone (default Asia/Kolkata)
  // scheduler.ts
  export async function runDue(ctx: Ctx, mods?: Module[]): Promise<string[]>;  // returns ids "module:schedule:slot" that ran
  // chat/telegram.ts
  export async function transportFor(env: Env, store: Store, deps: Deps): Promise<Transport>; // deps.transport if set; else TelegramTransport from secrets telegram.token / telegram.webhook_secret and setting telegram.chat_id
  ```

  `Ai` comes from Task 9. Until then, `ctx.ai` is a stub returning `null`. Task 9 swaps in the real one.
- **Scheduler algorithm** (not decided by the signatures):
  - For each enabled module and each schedule:
    - `every: n` → due when `minutesSinceMidnight % n === 0`. The slot is `local.date + " " + local.time`.
    - `at` → due when `local.time >= at(ctx)`. The slot is `local.date`. This catches up on skipped minutes.
  - Claim the slot with `INSERT OR IGNORE INTO schedule_runs`. Run `runSchedule` only if `meta.changes === 1`.
  - Errors are caught per schedule, logged through `ctx.log`, and don't stop other schedules.

- [ ] **Step 1: Write the failing tests.** Use a fake module with `at: () => "05:45"` and one with `every: 1`.
  - At 05:44 nothing runs.
  - At 05:45 it runs once.
  - Calling `runDue` again at 05:45 and at 05:47 doesn't run it again (Review Focus 1: no duplicate).
  - A first call at 06:10 (minutes skipped) runs once (catch-up).
  - The next day at 05:45 it runs again.
  - The `every:1` module runs once per minute.
  - A throwing module doesn't prevent the next module from running.
  - A disabled module never runs.
- [ ] **Step 2: Run the tests.** Expected: FAIL.
- [ ] **Step 3: Implement.** `enabled()` reads setting `<module>.enabled` (`on`/`off`), defaulting to `enabledByDefault`.
- [ ] **Step 4: Run the tests.** Expected: PASS.
- [ ] **Step 5: Commit.** `feat: module registry and idempotent scheduler`

---

### Task 6: Telegram linking + webhook

**Files:**
- Modify: `src/chat/telegram.ts`, `src/web/routes.ts`
- Test: `test/telegram.test.ts`

**Interfaces:**
- Consumes: `Store`, `buildCtx`, `modules`, `createRouter` from `tgnotify/router`, `TelegramTransport` from `tgnotify/telegram`.
- Produces:

  ```ts
  export async function connectTelegram(env: Env, deps: Deps, store: Store, token: string, origin: string): Promise<{ username: string; linkCode: string }>;
  //  getMe (validates token) → setSecret telegram.token; new webhook secret (randomId 24 → [A-Za-z0-9_-]) → setSecret telegram.webhook_secret;
  //  setWebhook(`${origin}/tg/webhook`); setCommands(all module commands + start/help); linkCode = randomId(6) stored kv "tg:link" ttl 600s
  export async function handleTelegramWebhook(req: Request, env: Env, deps: Deps): Promise<Response>;  // always 200 "ok" once parsed
  ```

- **Webhook flow:**
  1. Build the transport with `chatId` = setting `telegram.chat_id` (if it's empty, parse in open mode).
  2. `parse`.
  3. Dispatch:
     - `/start <code>`
       - If the code matches kv `tg:link`: store `telegram.chat_id` = inc.chat, delete the kv, and reply "Linked ✅".
       - If a chat is already linked, `/start` from another chat never gets this far, because `parse` drops it.
     - Before linking, every other incoming is ignored.
     - Commands go to the module `CommandSpec` named the same.
     - Actions go to `module.actions[name]`, parsing `"<module>:<name>:<arg>"`, then `transport.ack`.
     - Text goes to the first module with `onText`. If none, reply "Noted — capture arrives with the board."
     - `/help` lists the commands.

- [ ] **Step 1: Write the failing tests.** Telegram calls go through `fakeFetch` or `FakeTransport`.
  - `connectTelegram` stores secrets and calls `setWebhook` with the secret_token.
  - An invalid token (getMe 401) → throws, and nothing is stored.
  - A wrong secret header → 200 and nothing happens.
  - `/start WRONG` → not linked.
  - `/start <code>` after the 600 s TTL → not linked.
  - `/start <code>` → linked. A later `/start <code>` from another chat → ignored, and `chat_id` is unchanged (Review Focus 4).
  - `/lc` routes to the leetcode command. Assert this with a fake module registry passed in.
- [ ] **Step 2: Run the tests.** Expected: FAIL.
- [ ] **Step 3: Implement.** `handleTelegramWebhook` accepts optional `mods` for tests.
- [ ] **Step 4: Run the tests.** Expected: PASS.
- [ ] **Step 5: Commit.** `feat: telegram linking and webhook dispatch`

---

### Task 7: Setup page

**Files:**
- Create: `src/web/html.ts`, `src/web/setup.ts`
- Modify: `src/web/routes.ts`
- Test: `test/setup.test.ts`

**Interfaces:**
- Consumes: `modules`, `FieldSpec`, `Store`, `requireOwner`, `connectTelegram`.
- Produces:

  ```ts
  export function page(title: string, body: string): Response;   // shared shell: system font, light/dark via prefers-color-scheme, max-width 720px
  export const esc: (s: string) => string;
  export async function getSetup(req: Request, env: Env, deps: Deps): Promise<Response>;
  export async function postSetup(req: Request, env: Env, deps: Deps): Promise<Response>;  // 303 /setup?saved=<module>
  ```

- **Page sections:**
  - **Chat:**
    - token field
    - "Connect" button (POST `action=telegram`)
    - status shows `@username`, and the `/start <code>` to send if not linked
  - **General:** timezone (text, default `Asia/Kolkata`).
  - **One card per module:**
    - enabled toggle
    - its `FieldSpec`s
    - a per-module form posting `module=<id>`
  - **Google connections** (rendered by the calendar module in Task 12).
- **Secret fields** render as `type=password`, placeholder `•••• saved` when set, and are never prefilled.
- **POST rules:**
  - Checks the owner and a CSRF token: the hidden field `csrf` equals `hmac(SESSION_SECRET, "csrf:" + email)`.
  - A blank secret keeps the old one (Review Focus 5).
  - Toggles absent from the form become `off`.

- [ ] **Step 1: Write the failing tests.**
  - GET as the owner lists every module title.
  - A secret value never appears in the HTML after saving.
  - POST with a secret, then POST with that secret blank → the secret is still present.
  - POST without csrf → 403.
  - Toggling `reminders` off → `ctx.enabled("reminders") === false`.
  - POST `action=telegram` with a fake getMe → the page shows `/start ` and a code.
- [ ] **Step 2: Run the tests.** Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run the tests.** Expected: PASS.
- [ ] **Step 5: Commit.** `feat: setup page`

---

### Task 8: Reminders module (B12)

**Files:** Create `src/modules/reminders.ts`. Register it. Test: `test/reminders.test.ts`.

**Interfaces:**
- Produces `remindersModule: Module` with id `reminders`.
- **Settings:**
  - `b12_every` number, default `4`
  - `b12_due` time, default `09:00`
  - `b12_nag` time, default `20:00`
  - `b12_last_taken` text (YYYY-MM-DD), default = the date the module is first enabled
- **State:**
  - setting `reminders.b12_last_taken`
  - kv `rem:b12:sent:<date>`
- **Due rule:**
  - `due(date) = daysBetween(last_taken, date) >= every`.
  - Taken today → not due.
- **Schedules:**
  - `due` at `b12_due` → if due and not taken today → send "💊 B12 due" with a `[Taken ✓]` button (action `reminders:take:b12`).
  - `nag` at `b12_nag` → if still due → send "💊 Still due: B12" with the same button.
  - Nagging repeats every day at `b12_due` until taken. The `due` schedule fires daily and re-sends while overdue.
- **Taking it:**
  - Action `take` → set `b12_last_taken` = today, then edit the message to "💊 B12 taken ✓" with no buttons.
  - `/b12` command → same as `take`, with the reply "Logged B12 ✓".
- **Digest:** if due today → `{ heading: "💊 Reminders", lines: ["B12 due today"], buttons: [[{label:"Taken ✓", action:"reminders:take:b12"}]] }`.
- If taken today before 09:00 (from the digest), the 09:00 `due` sees "not due" and sends nothing.

- [ ] **Step 1: Write the failing tests.** Use `FakeTransport` and a fixed clock, with last_taken `2026-12-02`.
  - On `12-05` at 09:00 → nothing sent.
  - On `12-06` at 09:00 → one message with the Taken button.
  - On `12-06` at 20:00, not taken → nag.
  - Tap `take` at 20:05 → the edit removes the buttons, and last_taken is `12-06`.
  - On `12-07` at 09:00 → nothing.
  - Not taken on `12-06` → `12-07` at 09:00 sends again (daily nag).
  - Digest on `12-06` at 05:45 includes the line, and a `take` from the digest → no 09:00 message.
- [ ] **Step 2: Run the tests.** Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run the tests.** Expected: PASS.
- [ ] **Step 5: Commit.** `feat: B12 reminder module`

---

### Task 9: AI service (GitHub Models)

**Files:**
- Create: `src/ai/models.ts`
- Modify: `src/core/ctx.ts`
- Test: `test/ai.test.ts`

**Interfaces:**
- Produces:

  ```ts
  export interface Ai { complete(system: string, user: string, opts?: { json?: boolean; maxTokens?: number }): Promise<string | null> }
  export const MODELS_URL = "https://models.github.ai/inference/chat/completions";
  export function makeAi(deps: Deps, token: string | null, model: string, log: (m: string) => void): Ai;
  ```

- **Request:**
  - Headers: `Authorization: Bearer`, `Accept: application/vnd.github+json`, `X-GitHub-Api-Version: 2022-11-28`.
  - Body: `{ model, messages:[{role:"system"},{role:"user"}], max_tokens (default 300), response_format: {type:"json_object"} when json }`.
  - Default model setting `ai.model` = `openai/gpt-4.1-mini`. The token is the secret `github.ai_token`.
- **Returns null** (and logs a redacted reason) when:
  - there is no token
  - the status isn't 200
  - the content-type isn't JSON (the "OK" interception from spec §13)
  - there's no `choices[0].message.content`
  - 8 s pass (`AbortSignal.timeout(8000)`)
- **Ctx wiring:**
  - `buildCtx` sets `ctx.ai = makeAi(...)`.
  - The ai module's setup fields live under module id `ai`: `model` select (`openai/gpt-4.1-mini`, `openai/gpt-4.1`, `meta/Llama-3.3-70B-Instruct`) and `token` secret.
  - Register a settings-only `aiModule` (no schedules) so the setup page renders it.

- [ ] **Step 1: Write the failing tests.**
  - 200 JSON → the content.
  - `200 text/plain "OK"` → null.
  - 401 → null, and the log doesn't contain the token.
  - No token → null with no fetch call.
  - `json:true` sends `response_format`.
- [ ] **Step 2: Run the tests.** Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run the tests.** Expected: PASS.
- [ ] **Step 5: Commit.** `feat: GitHub Models client with null fallback`

---

### Task 10: GitHub activity module

**Files:** Create `src/modules/github.ts`. Register it. Test: `test/github.test.ts` with fixture events in `test/fixtures/events-*.json`.

**Interfaces:**
- Produces `githubModule: Module` with id `github`.
- **Settings:** `work_login` text, `work_token` secret, `personal_login` text, `personal_token` secret.
- **Helpers:**

  ```ts
  export interface Activity { pushes: { repo: string; commits: number; branch: string }[]; prsOpened: string[]; prsMerged: string[]; reviews: string[]; issues: string[]; comments: number; repos: string[] }
  export async function fetchActivity(deps: Deps, login: string, token: string, range: { start: Date; end: Date }): Promise<Activity>;
  export function countsLine(a: Activity): string;   // fallback, e.g. "7 commits in 2 repos · 1 PR merged · 3 reviews" ; empty → "quiet day"
  export async function summarize(ctx: Ctx, kind: "work" | "personal", a: Activity): Promise<string[]>; // AI → 1–3 lines; null → [countsLine(a)]
  ```

- **Fetching:**
  - `GET https://api.github.com/users/{login}/events?per_page=100&page=1..3`, with headers `Authorization: Bearer`, `User-Agent: daybot`, `Accept: application/vnd.github+json`.
  - Stop paging once an event is older than `range.start`.
  - Keep events with `created_at` in `[start, end)`.
- **Mapping:**
  - `PushEvent` → `payload.distinct_size` commits, branch from `payload.ref`.
  - `PullRequestEvent` with action `opened` → opened; `closed` and `payload.pull_request.merged` → merged. Titles are `"#N title"`.
  - `PullRequestReviewEvent` → reviews.
  - `IssuesEvent` opened/closed → issues.
  - `IssueCommentEvent` → comments++.
- **AI prompt:**
  - System: "Summarise a developer's GitHub activity for yesterday in at most 3 short plain-text lines. No markdown, no emojis, no preamble."
  - User: a compact JSON of the Activity.
- **Digest:**
  - Range = `localDayRange(addDays(local.date,-1), tz)`.
  - Sections `{heading:"💼 Work GitHub"}` then `{heading:"🏠 Personal GitHub"}`, only for configured accounts.
  - A 401/403 → line "⚠️ token rejected — update it in setup", and the other account still renders.

- [ ] **Step 1: Write the failing tests.**
  - The fixture includes a push at `2026-12-05T18:20Z` (23:50 IST on the 5th, counted) and one at `2026-12-05T18:40Z` (00:10 IST on the 6th, excluded). Digest at 2026-12-06 05:45 IST (Review Focus 3).
  - A merged PR is listed in `prsMerged`, not `prsOpened`.
  - AI null → the counts line.
  - AI lines are used when available.
  - A work 401 → warning line, and personal still present.
  - No events → "quiet day".
  - Paging stops when old events are reached: exactly 1 fetch for a fixture whose last event is older than the range.
- [ ] **Step 2: Run the tests.** Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run the tests.** Expected: PASS.
- [ ] **Step 5: Commit.** `feat: github activity module (events API)`

---

### Task 11: LeetCode module

**Files:** Create `src/modules/leetcode.ts`. Register it. Test: `test/leetcode.test.ts`.

**Interfaces:**
- Produces:
  - `leetcodeModule: Module` with id `leetcode`
  - `fetchDaily(deps): Promise<{ id: string; title: string; difficulty: string; url: string } | null>`
- **Request:** POST `https://leetcode.com/graphql` with headers `Content-Type: application/json`, `Referer: https://leetcode.com`, `User-Agent: Mozilla/5.0 daybot`. Query:

  ```
  query{activeDailyCodingChallengeQuestion{date link question{title difficulty questionFrontendId}}}
  ```

  `url = "https://leetcode.com" + link`.
- **Digest:**
  - `{heading:"🧩 LeetCode daily", lines:["<id>. <title> · <difficulty>"], buttons:[[{label:"Open", url}]]}`
  - On failure: `lines:["unavailable today"]`, no button.
- `/lc` command → the same, as its own message.

- [ ] **Step 1: Write the failing tests.**
  - The fixture response from spike §13 (`3561`, `Resulting String After Adjacent Removals`, `Medium`) → line `3561. Resulting String After Adjacent Removals · Medium` and the button url ends with `/problems/resulting-string-after-adjacent-removals/`.
  - 403 HTML → "unavailable today".
- [ ] **Step 2: Run the tests.** Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run the tests.** Expected: PASS.
- [ ] **Step 5: Commit.** `feat: leetcode daily module`

---

### Task 12: Calendar module (Google connections + iCal)

**Files:**
- Create: `src/modules/calendar/google.ts`, `src/modules/calendar/ical.ts`, `src/modules/calendar/index.ts`
- Modify: `src/web/routes.ts` (callback state `cal:`), `src/web/setup.ts` (connections block)
- Test: `test/calendar.test.ts` with `test/fixtures/*.ics` and `google-events.json`

**Interfaces:**
- Produces:

  ```ts
  export interface CalEvent { id: string; source: string; title: string; start: Date; end: Date; allDay: boolean; declined: boolean; link?: string }
  // google.ts
  export async function googleEvents(ctx: Ctx, conn: { email: string; label: string; calendars: string[] }, range: {start: Date; end: Date}): Promise<CalEvent[]>;
  //   refreshAccess(secret `google.refresh.<email>`) → GET https://www.googleapis.com/calendar/v3/calendars/{id}/events?singleEvents=true&orderBy=startTime&timeMin&timeMax
  //   declined = attendees[self].responseStatus === "declined"; link = hangoutLink ?? conferenceData entryPoint video uri
  //   GoogleAuthError → UPDATE google_connections SET status='reconnect' and rethrow
  export async function listCalendars(ctx: Ctx, email: string): Promise<{ id: string; summary: string }[]>;
  // ical.ts
  export function parseIcs(text: string, source: string, range: {start: Date; end: Date}, tz: string): CalEvent[];
  //   VEVENT: DTSTART/DTEND (UTC "Z", TZID=…, VALUE=DATE all-day), SUMMARY, UID, URL/X-GOOGLE-CONFERENCE,
  //   RRULE FREQ=DAILY|WEEKLY with INTERVAL, BYDAY, UNTIL, COUNT; EXDATE; ATTENDEE PARTSTAT=DECLINED only if the attendee mailto equals OWNER_EMAIL; unfolding of continuation lines
  // index.ts
  export const calendarModule: Module;    // id "calendar"
  export async function todayEvents(ctx: Ctx): Promise<{ events: CalEvent[]; warnings: string[] }>;  // merged, sorted, all-day + declined removed
  ```

- **Settings:**
  - `ical_sources` textarea: one per line, `Label | https://…ics`.
  - `ping_minutes` number, default `10`.
- **Google connections:**
  - Setup shows each connection (`email`, `label`, status, calendar checkboxes from `listCalendars`) and a "Connect a Google account" button.
  - The button → `/auth/google/start?cal=1` → `authUrl` with `calendar:true`, `access_type=offline`, `prompt=consent`, and state `cal:<random>`.
  - The callback:
    1. stores secret `google.refresh.<email>`
    2. upserts `google_connections` (label defaults to the email's domain)
    3. 303 `/setup`
  - **Any Google account can be connected here.** The owner check applies to sign-in, not connections.
- **Digest:**
  - `{heading:"📅 Today", lines:["10:30–11:00  Standup  (Work)", …]}`.
  - Meet links become `Join` buttons for at most the next 3 meetings.
  - No events → "No meetings 🎉".
  - Each warning becomes a line, e.g. "⚠️ <email>: reconnect in setup".
- **Schedule `ping`:** `every: 1`.
  - For timed, non-declined events starting in `(now, now + ping_minutes]`, send "⏰ in N min: <title>" (+ Join), once per event id.
  - Dedupe with kv `ping:<event id>:<start iso>`, TTL 1 day.
  - **Cost guard:** fetch events at most every 5 minutes. Cache `todayEvents` in kv `cal:today` with a 300 s TTL.
- `/today` → the digest section as its own message.

- [ ] **Step 1: Write the failing tests.**
  - The Google fixture with one declined event and one all-day → both excluded.
  - An ICS weekly standup (`RRULE:FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR`, `TZID=Asia/Kolkata`, 10:30) yields one event at `2026-12-07T05:00Z` on Monday 7 Dec and none on Sunday 6 Dec.
  - An `EXDATE` removes an instance.
  - A folded SUMMARY line is unfolded.
  - Merge sorts across sources.
  - A ping at 10:20 for a 10:30 event fires once, and a second `runDue` at 10:21 doesn't resend.
  - A Google `invalid_grant` → a warning line, the status is set to `reconnect`, and the iCal events still show (Review Focus 2).
- [ ] **Step 2: Run the tests.** Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run the tests.** Expected: PASS.
- [ ] **Step 5: Commit.** `feat: calendar module (google + ical, pings)`

---

### Task 13: Digest module

**Files:** Create `src/modules/digest.ts`. Register it last. Test: `test/digest.test.ts`.

**Interfaces:**
- Consumes `Module.digest` from all enabled modules, in registry order.
- Produces:
  - `digestModule: Module` with id `digest`
  - setting `time` (default `05:45`)
  - schedule `send` at that time
  - command `/digest`
  - `buildDigest(ctx): Promise<OutMessage>`
- **Message:**
  - title `☀️ <Weekday> <D> <Mon>` in the local date, e.g. `☀️ Sun 6 Dec`
  - one section per contributed Section
  - buttons = all section buttons, each section's rows appended in order
- **Isolation:** a module whose `digest()` throws contributes `{heading:<module title>, lines:["⚠️ couldn't load"]}`, and the others are unaffected.

- [ ] **Step 1: Write the failing tests.**
  - With fake modules contributing sections, the title is `☀️ Sun 6 Dec` at 2026-12-06 05:45 IST, and sections appear in registry order.
  - A throwing module → its warning line, and the others are present (Review Focus 2).
  - Running the `send` schedule twice at 05:45 → one message.
  - `/digest` sends immediately regardless of the schedule.
- [ ] **Step 2: Run the tests.** Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run the tests.** Expected: PASS.
- [ ] **Step 5: Commit.** `feat: morning digest`

---

### Task 14: Docs + deploy the owner's instance

**Files:**
- Create: `README.md`, `docs/setup-google.md`, `docs/setup-github.md`, `.dev.vars.example`
- Modify: `wrangler.jsonc` (`database_id`)

**Interfaces:** none new.

- [ ] **Step 1: Write the docs.**
  - **README:**
    - what daybot is
    - a "Deploy to Cloudflare" button: `https://deploy.workers.cloudflare.com/?url=https://github.com/Shanki200801/daybot`
    - the manual path:
      1. `npm i`
      2. `npx wrangler d1 create daybot`, then paste the id
      3. `npx wrangler d1 migrations apply daybot --remote`
      4. `npx wrangler secret put` for each of `OWNER_EMAIL`, `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `APP_KEY` (`openssl rand -base64 32`), `SESSION_SECRET` (`openssl rand -base64 48`)
      5. `npx wrangler deploy`
      6. visit `/setup`
    - the module list
    - "Secrets stay in your own Cloudflare account."
  - **setup-google.md:**
    - GCP project → OAuth consent screen External, **publish "In production"** (Testing expires tokens in 7 days)
    - enable the Calendar API
    - a Web client with redirect `https://<worker>/auth/google/callback`
    - the unverified-app warning is expected
    - if a Workspace admin blocks the app, use the private iCal URL
  - **setup-github.md:**
    - a dedicated fine-grained token per account (never the `gh` CLI token)
    - personal: Models: read; Metadata + Contents: read on all repos
    - work: read-only, with org approval / SSO notes
- [ ] **Step 2: Run the full suite.** Run `npx vitest run && npx tsc --noEmit`. Expected: all PASS.
- [ ] **Step 3: Deploy the owner's instance.**
  1. `npx wrangler d1 create daybot` (record the id in `wrangler.jsonc`)
  2. `npx wrangler d1 migrations apply daybot --remote`
  3. `wrangler secret put` for `OWNER_EMAIL`, `APP_KEY` and `SESSION_SECRET`, generated locally, never echoed
  4. `npx wrangler deploy`

  Expected: `https://daybot.<subdomain>.workers.dev/health` returns `ok`. Google client secrets wait on the owner's GCP client (spec §13).
- [ ] **Step 4: Commit and push.** `docs: self-hosting guide; deploy config`, then `git push`.
