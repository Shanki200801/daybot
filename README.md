# daybot

A personal morning assistant that lives in Telegram and runs on your own Cloudflare account, for free.

Every morning (05:45 by default) it sends one message with:

- **💼 / 🏠 GitHub**: what you did yesterday on your work and personal accounts, in a few lines.
- **🧩 LeetCode daily**: today's question, with its difficulty and a button to open it.
- **📅 Today**: your meetings, merged from several Google accounts and/or secret iCal links, with Join buttons.
- **💊 Reminders**: B12 every 4 days, with a "Taken ✓" button. It nags until you tap it.

Through the day it also sends a ⏰ ping 10 minutes before each meeting.

Commands: `/digest`, `/lc`, `/today`, `/b12`, `/help`.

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
- **Third parties:** your digest goes to your own Telegram chat. If AI summaries are on, GitHub activity counts and titles go to Workers AI in your own Cloudflare account.
- **Removal:** revoke access at <https://myaccount.google.com/permissions>, or delete the Worker and its D1 database to erase everything.
