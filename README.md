# daybot

A personal morning assistant that lives in Telegram and runs on your own Cloudflare account, for free.

Every morning (05:45 by default) it sends one message with:

- **💼 / 🏠 GitHub**: what you did yesterday on your work and personal accounts, in a few lines.
- **🧩 LeetCode daily**: today's question, with its difficulty and a button to open it.
- **📅 Today**: your meetings, merged from several Google accounts and/or secret iCal links, with Join buttons.
- **💊 Reminders**: B12 every 4 days, with a "Taken ✓" button. It nags until you tap it.
- **🗂 Board**: what's in progress on your [board](https://github.com/Shanki200801/board), and how many to-dos each board has.

Through the day it also sends a ⏰ ping 10 minutes before each meeting.

Any other text you send the bot is a quick note. It goes to your board, which sorts it onto one of your boards (see [Board](#board) below).

Commands: `/digest`, `/lc`, `/today`, `/b12`, `/board`, `/inbox`, `/help`.

Everything is a module (`src/modules/*`) behind a small contract (`src/core/module.ts`), and chat goes through the transport-neutral [tgnotify](https://github.com/Shanki200801/tgnotify) SDK. Adding a feature, or moving to another chat app, doesn't touch the rest.

**Secrets stay in your own Cloudflare account.** There is no shared server. You deploy your own copy, and tokens are stored encrypted (AES-GCM) in your own D1 database.

## Deploy

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/Shanki200801/daybot)

The button forks the repo, creates the D1 database and deploys the Worker. Afterwards, set the secrets (step 4 below) and apply migrations (step 3).

### Manual

```sh
npm i
npx wrangler login
npx wrangler d1 create daybot                     # paste the database_id into wrangler.jsonc
npx wrangler d1 migrations apply daybot --remote
npx wrangler secret put OWNER_EMAIL               # the Google account allowed to sign in
npx wrangler secret put GOOGLE_CLIENT_ID          # docs/setup-google.md
npx wrangler secret put GOOGLE_CLIENT_SECRET
openssl rand -base64 32 | npx wrangler secret put APP_KEY
openssl rand -base64 48 | npx wrangler secret put SESSION_SECRET
npx wrangler deploy
```

Then open `https://daybot.<your-subdomain>.workers.dev/setup`, sign in with Google, and:

1. **Chat:** create a bot with [@BotFather](https://t.me/BotFather), paste its token, press Connect, and send the bot the `/start <code>` shown.
2. **GitHub:** add your usernames and dedicated read-only tokens ([docs/setup-github.md](docs/setup-github.md)).
3. **Calendar:** connect one or more Google accounts, or paste secret iCal links ([docs/setup-google.md](docs/setup-google.md)).
4. **Reminders, timezone, digest time:** adjust as you like.
5. **Board (optional):** add your board's URL and API token ([Board](#board)).

## Board

The Board module connects daybot to [board](https://github.com/Shanki200801/board), a small kanban app that you deploy to your own Cloudflare account too.

- **Settings:** on the setup page, set **Board URL** (for example `https://board.<your-subdomain>.workers.dev`) and **Board token** (the board's `BOARD_API_TOKEN`). The token is stored encrypted like the other secrets.
- **Quick notes:** any text that isn't a command goes to your board, which files it on one board (falling back to Ideas when it can't tell). daybot replies with where it went, a button for each other board to move it, and an **↩︎ Undo** button that removes it.
- **Inbox fallback:** if the board isn't set up or can't be reached, the note is saved to daybot's inbox instead. Every 5 minutes daybot forwards waiting notes to the board. `/inbox` shows what's waiting.
- **`/board`:** what's in progress and how many to-dos each board has, with a button to open the board.
- **Digest:** the morning message gets a 🗂 Board section with the same summary.

## Study

A daily interview-prep lesson, sent as its own message (default 08:30, **Study → Send at** on the setup page).

- **Mix:** on weekdays, DSA and system design alternate; at weekends you get a long read. When a track runs out, another one fills in.
- **Message:** the track and title, a short summary, one recall question, and **📖 Read** / **✅ Got it** / **🔁 Again** buttons. **Again** brings the lesson back as a `🔁 Review` line three days later.
- **`/study`:** the next lesson right now. It doesn't affect the morning send.
- **Web:** `/study` is the archive (due reviews first, then everything delivered by date, then what's coming up) and `/study/<id>` is the lesson, behind the same Google sign-in as the setup page. The **Read** button links there, using the address you first signed in on.
- **Lessons:** one markdown file per lesson in `content/study/` (format in [the design](docs/superpowers/specs/2026-12-06-study-design.md)). After changing them, run `npm run build:study` and commit the regenerated `src/modules/study/lessons.gen.ts`; a test fails if you forget.

## Develop

```sh
cp .dev.vars.example .dev.vars   # fill in
npx wrangler d1 migrations apply daybot --local
npm run dev
npm test && npm run typecheck
```

## Free-tier budget

- One cron trigger runs every minute, and the scheduler claims each slot in D1, so nothing runs twice.
- Calendar data is cached for 5 minutes.
- AI summaries use Workers AI on your own account: a handful of calls a day, well inside the free daily allowance. Quiet days use none.
- If the AI is unavailable, the digest falls back to plain counts.

## Privacy

Each daybot instance is private to the person who deploys it. It runs in that person's own Cloudflare account and nobody else operates it.

- **Google:** daybot asks for your email (to check that you are the owner) and read-only access to the calendars you connect. It reads only today's events, to build your digest and meeting reminders. Nothing is written to your calendars.
- **Storage:** tokens are encrypted (AES-GCM) in the instance's own D1 database. Today's events are cached for a few minutes. Nothing is sent to the authors of daybot.
- **Third parties:** your digest goes to your own Telegram chat. If AI summaries are on, GitHub activity counts and titles go to Workers AI in your own Cloudflare account. If the Board module is set up, the free text you send the bot goes to your own board app, which sends it to Workers AI in its Cloudflare account to sort it.
- **Removal:** revoke access at <https://myaccount.google.com/permissions>, or delete the Worker and its D1 database to erase everything.
