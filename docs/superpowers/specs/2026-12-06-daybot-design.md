# daybot — personal assistant bot + idea board (design)

Status: **approved by owner** · 2026-12-06
Repos: `Shanki200801/tgnotify` (extended into a messaging SDK) and a new personal repo `daybot` (working name).
Owner: Shashank (personal GitHub `Shanki200801`).

## 1. Intent

A second Telegram bot that runs the owner's day:

1. Every morning, a summary of yesterday's GitHub work — **work and personal accounts kept separate**, a few lines each.
2. Today's LeetCode daily question: title and difficulty.
3. A place to dump thoughts, ideas, and todos from the phone that **auto-sorts into the right board**: Personal Projects, Work Projects, IRL Todos, Ideas. Viewed and managed on a simple, good-looking web board.
4. A B12 supplement reminder every 4 days.
5. Today's meetings with timings.

The owner uses a Mac, a Linux machine, and a phone. Everything must be in sync, so all state lives in the cloud. Nothing runs locally.

The repo is a **template anyone can deploy for themselves**. The owner will not host for, or hold secrets of, anyone else. Each deployment has exactly one owner.

It must be **malleable**:
- New ideas are added as modules.
- The chat platform is swappable, with Discord as the named next target.

## 2. Goals, non-goals, anti-goals

**Goals**
- Free to run: Cloudflare free tier, GitHub Models free tier, Google APIs free quota.
- One-click-ish self-hosting: a "Deploy to Cloudflare" button, plus a documented `wrangler` path.
- A first-run setup page after Google sign-in. Everything except bootstrap secrets is configured there.
- A module system: each feature declares its schedule, its commands, and its setup fields. Adding a feature means adding one module.
- A transport-agnostic message model. Telegram is first; Discord can be added without touching modules.
- A board that looks good on a phone and a laptop, in light and dark.

**Non-goals**
- Multi-user or multi-tenant hosting. No shared instance, no sign-ups.
- Native apps, or Obsidian/Fizzy integration.
- Solving LeetCode, or tracking LeetCode progress (for now).
- Jira-grade features: sprints, Gantt, estimates, assignees.

**Anti-goals** (failure even if it technically works)
- The owner ends up holding anyone else's tokens.
- The board is ugly or clunky on a phone. Fizzy was rejected for looks.
- Anything that needs a server babysat, or a paid plan, to keep working.
- A first visitor to a fresh deployment can claim it.

## 3. Constraints

- **Runtime: Cloudflare Workers (free plan).**
  - 100k requests/day.
  - 10 ms CPU per invocation. Network wait doesn't count, but heavy CPU work in one request does.
  - D1 (SQLite) for state. Cron Triggers for schedules.
- **tgnotify rules carry over to anything added to it:**
  - Zero runtime dependencies.
  - The token is redacted from every error.
  - HTML escaping.
  - 4000-char split.
  - 429 retry.
  - Tests run against a local stub, never real Telegram.
- **Google**
  - Each self-hoster creates their own OAuth client.
  - `calendar.readonly` is a sensitive scope. The OAuth app must be published as "In production", not "Testing". Testing-mode refresh tokens expire after 7 days.
  - Unverified is fine for one user, but they see a one-time "unverified app" warning.
  - The owner's **work** Google Workspace may block unverified third-party apps. This is an open risk; the first spike checks it.
- **GitHub**
  - The work org may require approval for fine-grained PATs, or SSO authorization for classic PATs. Setup must surface a clear error when org repos are invisible.
- **GitHub Models free tier** has low daily request caps. Daily usage must stay around 50 calls or fewer:
  - 2 summaries per day
  - one classification per captured message
- **Discord**
  - Its HTTP interactions endpoint works on Workers.
  - Receiving **plain-text messages** needs a persistent Gateway websocket, which Workers can't hold for free. On Discord, capture is therefore a slash command (`/note <text>`) instead of free text.
  - The transport interface must allow this difference.
- **Commits** go to the owner's personal GitHub. Run `git-personal &&` before any git commit/push in the same shell call. Remotes must be HTTPS.

## 4. Approaches considered

| | Approach | Trade-off | Outcome |
|---|---|---|---|
| A | Worker + hosted Fizzy as the board | Free and polished, but a 1,000-card lifetime cap, and the owner finds it ugly | Rejected |
| B | Worker + our own small board in the same Worker (D1) | Free with no limits, one repo, easy to extend; we build and maintain the UI | **Chosen** |
| C | Self-hosted Vikunja + Node bot on an always-on box | Full OSS Jira-like tool, but a server to babysit, a tunnel, and backups | Rejected |
| — | Fork Projektor (MIT, Workers + D1) | Already on Workers, but a 6 MB Jira+Notion hybrid with its own auth and team features; more removal than building | Rejected |
| — | Hosted multi-user service | Would make the owner custodian of others' secrets | Rejected by the owner |

The owner also chose:
- **Google sign-in** rather than tgnotify's Telegram one-time-code login.
- **Extending tgnotify into a messaging SDK** rather than writing Telegram code inside the app.

## 5. Architecture

```
            ┌──────────── Cloudflare (owner's own account) ────────────┐
Telegram ──▶│  Worker  /tg/webhook ─┐                                   │
Discord* ──▶│          /dc/interact ┼─▶ Transport adapter ─▶ Router     │
Browser  ──▶│          /, /board, /setup, /auth/*  (Google sign-in)     │
Cron(1m) ──▶│          scheduled() ─▶ Scheduler ─▶ Modules ─▶ Transport │
            │                     D1: settings, secrets(enc), cards…    │
            └──────────────────────────────────────────────────────────┘
   outbound: api.telegram.org · api.github.com · models.github.ai · googleapis · leetcode.com
   * Discord adapter is a later phase
```

### 5.1 Messaging SDK (in the tgnotify repo)

New subpath exports, **with Go (`bot` package) and Python (`tgnotify.bot`) equivalents** (owner decision, 2026-12-06), all bound by tgnotify's `docs/messaging-contract.md`. daybot uses the TypeScript ones. The TS modules are Web-standard APIs only, so they must not import `./index.ts` (that keeps `node:` imports out of Workers bundles).

**`tgnotify/core`: transport-agnostic types**
- `OutMessage`:
  - title?
  - sections: `{ heading?, lines[] }[]`
  - buttons: `{ label, url? | action? }[][]`
  - silent?
- `Incoming` is one of:
  - `{ kind: "text", text }`
  - `{ kind: "command", name, args }`
  - `{ kind: "action", action, ref, ackId }` (`ref` is a `MessageRef`)

  Each also carries `from`, `chat` and `transport`.
- `Transport` interface:
  - `send(OutMessage) → MessageRef`
  - `edit(ref, OutMessage)`
  - `parse(Request) → Incoming | null`, which includes verifying the request is authentic
  - `capabilities` (e.g. `freeText: boolean`)

**`tgnotify/telegram`: Telegram transport, Workers-safe**
- Renders `OutMessage` to HTML with escaping and the 4000-char split.
- Uses `a:<action>` callback data (kept separate from the poller's `tg:<nonce>:<idx>`). The constructor throws if the token or webhook secret is missing.
- Verifies `X-Telegram-Bot-Api-Secret-Token`.
- Provides `setWebhook` and `setMyCommands` helpers.
- Retries on 429.
- Redacts the token from errors.
- Accepts updates only from the configured chat id.

**`tgnotify/discord`: later phase**
- Ed25519 signature verification.
- Renders to embeds and components.
- Maps slash commands to `command` and `action`.

**`tgnotify/router`: tiny dispatcher**
- `createRouter().command(name, fn).action(prefix, fn).text(fn).fallback(fn)`, then `handle(inc, ctx)`. As built in tgnotify v0.2.0.

Existing Node, Go and Python code stays as it is.

**Naming.** The repo keeps the name `tgnotify` for now, even though it becomes multi-transport *(owner's call later)*.

### 5.2 App (daybot repo)

**Module contract.** Every feature is one module:

```ts
interface Module {
  id: string; title: string;
  settings: FieldSpec[];                 // rendered on the setup page (text, secret, time, toggle, select)
  schedules?: Schedule[];                // e.g. { id: "digest", at: "08:00" } | { everyMinutes: 1 }
  commands?: CommandSpec[];              // { name, description, handler }
  actions?: Record<string, ActionHandler>; // button handlers, namespaced "<module>:<action>"
  onText?: TextHandler;                  // at most one module claims free text (capture)
  digest?: (ctx) => Promise<Section | null>; // contributes a section to the morning digest
}
```

**Context.** Modules receive a `ctx` holding:
- settings and decrypted secrets
- D1
- the transport
- the owner's timezone
- a logger that redacts secrets

**Modules never import Telegram.**

**Scheduler.**
- One Cron Trigger runs every minute.
- `scheduled()` checks each enabled module's schedules against "now" in the owner's timezone and runs any that are due.
- A `schedule_runs` row (module, schedule, local date/slot) makes each run idempotent, so retries and overlaps don't double-send.
- Times are therefore editable on the setup page without redeploying, and the free plan's cron-trigger count limit doesn't matter.

**Modules in v1**

| Module | Behaviour |
|---|---|
| `digest` | At the configured time (default **05:45 IST**, owner decision: after LeetCode's 00:00 UTC = 05:30 IST reset, so the daily is today's), collects `digest()` sections from enabled modules in a fixed order and sends one message. Also `/digest` for on demand. |
| `github` | For each configured account (label + token + kind `work`/`personal`), fetches yesterday's activity in owner-local time. GraphQL `contributionsCollection` covers commits per repo, PRs opened, reviews and issues; Search covers PRs merged by the user that day. It then asks the AI for 2–3 plain lines per account. No activity → "quiet day". Private org repos are included when the token can see them. |
| `leetcode` | Today's daily from LeetCode's public GraphQL `activeDailyCodingChallengeQuestion`: title, difficulty, link button. `/lc` on demand. Risk: LeetCode's bot protection may block Worker IPs. Show "unavailable" rather than fail the digest. |
| `calendar` | **Several calendar sources, merged** *(owner decision)*. A source is one of: (a) a connected Google account (OAuth, `calendar.readonly`), **separate from the sign-in account**, so the owner signs in with a personal account and connects work + personal as sources; (b) a **private iCal URL** *(owner decision: v1 fallback for when a Workspace admin blocks the OAuth app)*. Per source: a label and the calendars picked (Google) — the primary calendar by default. Today's events from all sources are merged and sorted, then shown in the digest with times, source label and Meet links. A ping 10 minutes before each timed event (every-minute schedule, deduped per event across sources). Skips all-day events and events the owner declined; for iCal, declined status is honoured where the feed carries `PARTSTAT`. `/today` on demand. |
| `reminders` | Generic interval reminders. v1 ships one preset: **B12 every 4 days**, due-time default 09:00, with a `[Taken ✓]` button. Tapping restarts the 4-day cycle from that date. If not taken, it nags again at 20:00 and **every following day at the due time until taken** — no rolling silently to the next slot. If "Taken" is tapped from the digest before 09:00, the 09:00 reminder is skipped. The first cycle starts from a "last taken" date entered on the setup page (default: the day it's enabled). `/b12` marks it taken. It also contributes a "B12 due today" line to the digest. The design should make adding another reminder a setup-page action, not code. |
| `capture` + `board` | Free text (Telegram) or `/note` (Discord) becomes **exactly one card per message** *(owner decision; no AI splitting)*. AI classifies it into one of the boards using each board's name + description (editable), and also returns a cleaned title and an optional body. Reply: `💡 Ideas: "<title>"` with buttons for the other boards (move) and Undo. Callback data must fit Telegram's 64 bytes, so use short ids. If the AI fails or isn't confident, the card goes to the first board (default **Ideas**) and the reply says so. |

**AI.**
- A thin `ai` service over the GitHub Models inference endpoint, using the token of whichever GitHub account the owner marks as the "AI account" (default: the personal one).
- Model id is a setting, with a small capable free-tier model as default.
- Prompts are kept in one file. Output is strict JSON for classification.
- On any AI error, fall back:
  - Classification goes to the default board.
  - The summary becomes raw counts, e.g. "7 commits in 2 repos, 1 PR merged".

**Data (D1)**
- `settings` (module, key, value)
- `secrets` (key, AES-GCM ciphertext, iv). The key comes from Worker secret `APP_KEY`.
- `boards` (id, name, description, position, color). Seeded with the 4 boards; the owner can add, rename, archive and reorder.
- `columns` (id, board_id, name, position). Default Todo / Doing / Done.
- `cards`
  - id, board_id, column_id, position, title, body (markdown), tags (JSON), source (`telegram`/`discord`/`web`)
  - created_at, updated_at, archived_at
- `schedule_runs`, `reminder_state`, `sent_pings`, `sessions` *(if not stateless)*

**Auth and bootstrap**
- **Deploy-time secrets/vars** are set by the Deploy button prompts or `wrangler secret put`. They are needed before anyone can sign in:
  - `OWNER_EMAIL`
  - `GOOGLE_CLIENT_ID`
  - `GOOGLE_CLIENT_SECRET`
  - `APP_KEY`
  - `SESSION_SECRET`

  **Sign-in is refused for any email except `OWNER_EMAIL`.** That closes the "first visitor claims it" hole.
- **Google sign-in** uses the OAuth code flow with scopes `openid email` only, and stores no refresh token.
- **Calendar connections** are a separate OAuth flow from the setup page ("Connect a Google account"). It uses the same OAuth client and requests `openid email calendar.readonly` with `access_type=offline`, `prompt=consent`. Any Google account can be connected, not just `OWNER_EMAIL`. Each connection's refresh token is stored encrypted, keyed by the connected email. Connections can be removed, and a revoked or expired token shows "reconnect" on the setup page plus a one-line warning in the digest.
- **One active chat platform at a time** *(Claude's call: the owner asked to be able to move to Discord, not to run both)*. `ctx` holds a single transport. Switching platforms on the setup page re-links the new one and turns the old webhook off. The `Transport` interface still carries the platform in `MessageRef`, so running both later is an additive change.
- **Session** is an HMAC-signed, HttpOnly, Secure, SameSite=Lax cookie, 30 days.
- **Telegram linking**
  1. The owner pastes the BotFather token on the setup page.
  2. The app calls `setWebhook` with a random secret token, plus `setMyCommands`.
  3. The page shows a one-time `/start <code>`.
  4. The owner sends it to the bot, which locks the bot to that chat id.
  5. Messages from any other chat are ignored.

**Web UI**
- **`/setup`**
  - Rendered from module `FieldSpec`s.
  - Sections: Chat platform, Modules (toggle + fields), GitHub accounts (add/remove, kind, "test" button that shows what's visible), Google (connect/reconnect, pick calendars), Boards, Timezone, AI model.
  - Secrets are write-only after save: shown as `••••` with "replace".
- **`/board`**
  - Board switcher (tabs or sidebar).
  - Columns with cards. Drag and drop that **works on touch**; HTML5 DnD alone does not work on mobile, so use pointer-based dragging and offer a "Move to…" menu as well.
  - Quick-add, card detail (title, markdown body, tags, move board), search, archive.
  - Visual direction *(builder's call within this)*:
    - minimal, calm, Linear/Things-like
    - generous spacing, system font stack
    - light and dark following the system
    - board colors as small accents only
    - mobile-first
- No heavy framework is required. Keep the client bundle small and the Worker's CPU per request low.

## 6. Deployment and self-hosting

- The README "Deploy to Cloudflare" button provisions the Worker + D1 from `wrangler.jsonc` and prompts for the deploy-time secrets.
- The manual path is documented: `npm i`, `wrangler d1 create`, `wrangler secret put …`, `wrangler deploy`.
- `docs/setup-google.md`: create a GCP project → OAuth consent (External, **In production**) → web client with redirect `https://<worker>/auth/google/callback`. Includes what to do if a Workspace admin blocks the app.
- `docs/setup-github.md`: fine-grained vs classic PAT, the scopes needed for activity and for Models, and the org approval/SSO notes.
- D1 migrations live in the repo and run on deploy.
- **The owner's own instance is just one deployment of the template.** No owner-specific values are committed.

## 7. Build order

1. **Spike (throwaway):** confirm the risky externals from a Worker:
   - Google OAuth with the work account (is it blocked?). If it is, check whether the work calendar's private iCal URL is available.
   - GraphQL `contributionsCollection` for the work org with a work PAT
   - LeetCode GraphQL from Worker IPs
   - a GitHub Models call

   **If work GitHub is blocked**, the work section shows what the token can see (public activity) plus a one-time setup note. There is no other fallback in v1.
2. **SDK:** `tgnotify/core`, `tgnotify/telegram`, `tgnotify/router`, with stub-based tests. Tag a release.
3. **App skeleton:** Worker, D1 migrations, Google sign-in + owner lock, setup page, Telegram linking, module registry, scheduler.
4. **Modules:** reminders (simplest, proves the scheduler and buttons) → leetcode → github + ai → calendar → digest.
5. **Board + capture:** board UI, capture with classification and move buttons.
6. **Self-host polish:** Deploy button, docs, a fresh-account dry run.
7. **Later:** Discord transport (`/note` capture), more reminder presets, new modules.

## 8. Testing

- **SDK:** unit tests against a local stub HTTP server (existing pattern). No real Telegram.
- **App:** Vitest with the Workers pool (Miniflare D1).
  - Scheduler: due/idempotency across timezone and DST-free IST, and a non-IST timezone.
  - Each module against recorded fixtures for GitHub, LeetCode, Google and Models.
  - Webhook auth (bad secret token, wrong chat).
  - Owner-only sign-in.
  - Secret encryption round-trip.
- **Board UI:** a manual checklist on phone + desktop, light + dark.

## 9. Decided by the owner

- A second bot via BotFather. Telegram first, and the design must allow moving to Discord.
- GitHub Models for AI. Must be free.
- Work and personal GitHub summarized separately, for the previous day.
- Boards: Personal Projects, Work Projects, IRL Todos, Ideas. More can be added.
- Own board, built by us. No Fizzy, no fork. Must look good.
- Google sign-in (not tgnotify login). A setup page for configuring the bot.
- Self-host template. The owner never holds others' secrets.
- tgnotify is extended into the messaging SDK.
- Digest contents and layout as played back:
  - one message
  - work/personal GitHub sections
  - LeetCode line with an Open button
  - today's meetings
  - B12 line with a Taken button
- Hosted on the web for sync across Mac, Linux and phone.
- Calendar reads from several connected Google accounts (separate from sign-in), merged.
- A private iCal URL is a v1 fallback calendar source.
- One captured message = exactly one card.

## 10. Calls made by Claude (owner to check)

- App working name `daybot`; separate personal repo.
- Meeting ping 10 min before. (Digest time 05:45 IST is an owner decision.)
- B12: cycle restarts from the day "Taken" is tapped; a 20:00 nag if not taken.
- "Yesterday" = owner-local calendar day.
- AI fallback is the default board (Ideas) with a note.
- The SDK keeps the `tgnotify` name for now; the messaging modules ship in TS, Go and Python (owner asked for parity).
- One every-minute cron plus a DB-driven scheduler instead of fixed cron expressions.
- Discord capture is via `/note` (a platform constraint).
- Design doc lives in `Workspace/Personal/docs/` until the `daybot` repo exists, then moves into it.
- One active chat platform at a time.
- B12 nags daily until taken; a tap from the digest skips the 09:00 reminder; the first cycle starts from a "last taken" date set on the setup page.
- If work GitHub is blocked: show what's visible plus a setup note; no other fallback.

## 11. Left to the builder

- UI framework (or none), CSS approach, and the drag-and-drop implementation, within the visual direction and the mobile-touch requirement.
- Exact GitHub API queries and the AI prompts and model id defaults.
- The session format and whether sessions are stateless.
- The D1 schema details beyond the tables listed.
- Error-message wording and setup-page layout.

## 12. Owner answers after review (2026-12-06)

- The digest runs at **05:45 IST**. LeetCode resets at 00:00 UTC (05:30 IST), so the digest shows today's question.
- The repo is public from day one: `Shanki200801/daybot`.
- `OWNER_EMAIL` is the owner's personal Gmail. It is set at deploy time and never committed.

## 13. Spike results (2026-12-06, throwaway Worker `daybot-spike`)

| External | Result | Consequence for the build |
|---|---|---|
| LeetCode GraphQL from a Worker | ✅ `activeDailyCodingChallengeQuestion { date link question { title difficulty questionFrontendId } }`. `date` is the UTC date. | As designed. The field is `questionFrontendId`. |
| Telegram via `tgnotify/telegram` v0.2.0 on Workers | ✅ sendMessage from a Worker | As designed |
| GitHub activity: `contributionsCollection` | ⚠️ Counts only default-branch commits. Work feature-branch pushes are missing (0 commits shown on an active day). | **Use the Events API instead:** `GET /users/{login}/events` with the account's token. Private org events are included, and pushes are counted on any branch. Filter by owner-local "yesterday". Use `PushEvent` (`payload.distinct_size`), `PullRequestEvent` (opened / closed+merged), `PullRequestReviewEvent`, `IssuesEvent`, `IssueCommentEvent`, `CreateEvent`. Cap is 300 events / 90 days, which is plenty for one day. |
| GitHub Models | ❓ Unverified. The owner's local network intercepts `models.github.ai` and answers `200 text/plain "OK"` even for a bogus token. | Verify from the Worker with a dedicated `models: read` fine-grained token. The AI fallbacks in §5.2 stay mandatory. |
| Tokens | Auto-mode refused uploading the broad `gh` CLI tokens (delete_repo, admin:org, work org access) to Cloudflare. | **daybot only ever uses dedicated, narrow tokens**: a personal fine-grained token (Models: read; Contents/Metadata read on all repos) and a work read-only token. `docs/setup-github.md` must say so. |
| Google OAuth (work Workspace) | Not tested yet. It needs the owner's GCP project and OAuth client. | Still the first thing to verify when the calendar module is built. The iCal fallback stays in v1. |
