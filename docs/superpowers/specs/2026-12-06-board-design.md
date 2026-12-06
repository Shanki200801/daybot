# Board: a separate app, bridged to daybot (design)

Status: **draft for owner review** · 2026-12-06
Builds on: [daybot design](2026-12-06-daybot-design.md) §1 item 3, §5.2 `capture` + `board`, Data, Web UI `/board`. Everything there still holds unless this page changes it.

## 1. Intent

A place to dump thoughts, ideas and todos from the phone. Each one **auto-sorts into the right board**: Personal Projects, Work Projects, IRL Todos or Ideas. You view and manage them on a simple web board that looks good on phone and laptop, in light and dark.

What changed on 2026-12-06: the board is **its own app in its own repo**, not part of daybot. daybot talks to it over a small bridge. That keeps daybot a chat bot and lets other sources feed the board later (a web quick-add, email, a Discord bot).

## 2. Owner decisions (2026-12-06)

| Question | Decision |
|---|---|
| Where the board lives | Its own repo and Worker. |
| Bridge | **HTTP API + bearer token.** The board exposes a small JSON API; daybot calls it with a shared token. When both Workers run on the same Cloudflare account, an optional service binding carries the same calls without a public network hop. |
| Who sorts notes into boards | **The board.** daybot only forwards the text. |
| Stack | **Same as daybot:** Cloudflare Worker + D1 + Workers AI, TypeScript, Google sign-in (owner only). |
| Who builds | Claude, after the owner approves the plan. Every change goes through a PR on the personal GitHub (Shanki200801), which Claude merges and deploys. |
| Unchanged from the daybot spec | One message = exactly one card (no AI splitting). Move buttons and Undo on the reply. Fallback to Ideas when the AI fails. Drag and drop that works on touch, plus a "Move to…" menu. Calm, minimal Linear/Things-like look, mobile first, system light/dark. |

## 3. Approaches considered (bridge)

| | Approach | Trade-off | Outcome |
|---|---|---|---|
| A | HTTP API + token, optional service binding | Works wherever the board is hosted; small, explicit contract | **Chosen** |
| B | Service binding only | Simplest and private, but ties both apps to one Cloudflare account | Rejected |
| C | Shared D1 database | Least code, but the two repos become coupled through the schema | Rejected |

## 4. Shape

```
Telegram ──▶ daybot ──(Bearer BOARD_API_TOKEN)──▶ board  /api/*   ──▶ D1 (boards, columns, cards, corrections)
                │  inbox table = buffer when board is      │  Workers AI: sort + clean title
                │  unset or unreachable                    │
Browser ───────────────────────────────────────────────▶ board  /b/:board, /c/:card, /search, /boards  (Google sign-in, owner only)
```

### 4.1 Bridge contract (board side; all JSON, `Authorization: Bearer <BOARD_API_TOKEN>`)

| Call | Body → result |
|---|---|
| `POST /api/cards` | `{ text, source, external_id? }` → `201 { card, sorted }`. `sorted=false` means the AI failed and the card went to the default board. A repeated `external_id` returns `200` with the existing card, so daybot can retry safely. |
| `PATCH /api/cards/:id` | `{ board_id?, column?, archived? }` → `200 { card }`. A board change is recorded as a correction. |
| `GET /api/boards` | → `200 { boards: [{ id, name }] }` |
| `GET /api/digest` | → `200 { doing: card[] (max 10), todo: [{ board, count }] }` |

A `card` is `{ id, board_id, board, column, title, body, tags, url }`. Card ids are 8 characters and board ids at most 8, so a Telegram button like `board:mv:<card>:<board>` fits in the 64-byte callback limit.

### 4.2 daybot side

- New `board` module with settings `url` and `token` (secret).
- **Free text:** forwarded to `POST /api/cards`. The reply is `💡 Ideas: "<title>"`, with buttons to move the card to each other board and an Undo button. If the board is unset or unreachable, the text goes into the existing **inbox** table instead, with the current "📥 Saved to your inbox" reply.
- **Every 5 minutes:** forwards waiting inbox notes, using `external_id = "daybot-inbox:<id>"` so retries can't duplicate.
- **Digest:** a "🗂 Board" section listing what's in Doing and counts of To-do items per board. `/board` sends the same section plus a link.

## 5. Calls made by Claude (owner to check)

- **Repo name** `Shanki200801/board`, Worker `board`. It's a working name; renaming is cheap.
- **Shared code is copied, not packaged:** crypto, session, Google sign-in, html shell and the Workers AI client are copied from daybot. A shared package isn't worth it for two apps yet.
- **Same Google OAuth client** as daybot. You add a second redirect URI (`https://board.<subdomain>.workers.dev/auth/google/callback`) instead of creating a new client.
- **Seeded boards** with fixed ids, each with three columns: Todo, Doing, Done.

  | id | name | description (editable; the AI reads it) |
  |---|---|---|
  | `personal` | Personal Projects | Side projects, code and things I'm building for myself |
  | `work` | Work Projects | Tasks and ideas for my job |
  | `irl` | IRL Todos | Errands, chores and real-world things to do |
  | `ideas` | Ideas | Thoughts, someday-maybes and anything else (default) |

- **Learning from corrections:** when you move a card to another board, the move is saved, and the last 8 moves are shown to the AI as examples next time.
- **UI:** server-rendered HTML plus one small vanilla-JS file for pointer-based drag and drop. No framework, no build step for the client.
- **Card order** uses fractional positions (a REAL column), so moving a card writes one row.
- **Markdown in card bodies** uses a small built-in renderer that escapes first. It supports bold, italic, code, links (http/https only), lists and paragraphs.
- **New cards** go to the top of the board's first column.
- **Search** is a SQL `LIKE` over title and body. It's enough for a personal board; FTS can come later.

## 6. Non-goals for this round

- Due dates, reminders on cards, attachments, multiple users, sharing.
- Discord capture: it comes with the Discord transport, later.
- A native app.
