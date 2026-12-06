# Study: a daily interview-prep lesson from daybot (design)

Status: **owner-directed** · 2026-12-06

## 1. Intent

The owner is preparing for **backend / full-stack SWE interviews at mid level (2–5 years)**, with interviews **within a month**. Every morning daybot sends one short lesson. Every lesson can also be read on the web, in an archive that keeps every day's lesson.

## 2. Owner decisions (2026-12-06)

| Question | Decision |
|---|---|
| Delivery | A **separate daily message at 08:30 IST**, not part of the 05:45 digest. |
| Mix | **Balanced.** On weekdays, data structures/patterns and system design alternate. On weekends, a long read (a classic paper or engineering post). |
| Pace | High-yield topics first. About 32 lessons, enough for a month. |
| Storage | Readable **on the web inside daybot**, owner-only, behind the existing Google sign-in. There is an archive of every day's lesson. |
| Content | Written ahead of time by Claude and checked, not generated at runtime by the Workers AI model, which gets technical detail wrong. |

## 3. Lesson pack

There is one markdown file per lesson in `content/study/<id>.md`. Ids look like `dsa-01`, `sd-01`, `read-01`. The number is the order within the track, high-yield first. The format is strict and simple, so a small parser handles it:

```markdown
---
id: sd-02
track: design            # dsa | design | read
title: Caching: strategies, invalidation and stampedes
summary: One to three plain-text sentences. They are used verbatim in the Telegram message.
question: One recall question, answerable in a few sentences.
read: Title of a deep read | https://example.com/canonical-url
read: Optional second link | https://example.com/another
---

## The idea
## How it works
## Costs and tradeoffs
## Where real systems use it
## What interviewers probe
## Answer
(the answer to `question`)
```

The rules:
- Frontmatter values are single lines.
- `read:` can repeat, written as `Title | URL`.
- The body is plain markdown: headings, paragraphs, lists, **bold**, *italic*, `code`, fenced code blocks and http(s) links.
- `## Answer` is always the last section.
- Each lesson takes about 5 minutes to read (600–900 words). Read-track lessons summarise the source and say what to take from it.

## 4. daybot module `study`

**Schedule `send`** runs at `study.time`, default `08:30`, in the owner's timezone. It picks today's lesson:
- Saturday or Sunday: the next unsent `read` lesson.
- A weekday: the next unsent lesson from whichever of `dsa` or `design` was sent less recently.
- If the chosen track has run out, it falls back to any track with unsent lessons.

**Spaced repetition.** If a lesson marked "Again" is due today, the message adds a line `🔁 Review: <title>` with its link. This happens even when every new lesson has been sent.

**Telegram message:**
- `📚 <Track>: <title>`
- the summary
- `❓ <question>`
- buttons: **Read** (URL to the web page), **Got it**, **Again** (due again in 3 days)

The callback data must fit in 64 bytes.

**`/study`** sends the next lesson now. It follows the same rules, but on any day it alternates `dsa` and `design` and then falls back to `read`. It doesn't stop the 08:30 send.

**When everything is sent**, the morning message says so once and lists anything due for review.

**Storage** is a D1 table recording, per lesson, when it was sent, its status (`sent | got | again`) and, for "Again", when it's due.

## 5. Web (owner only, existing Google sign-in)

**`/study`, the archive:**
- Lessons delivered so far, newest first, grouped by date, each showing its track, title and a status badge.
- Lessons due for review are shown first.
- Below that, "Coming up": the remaining lessons by track, readable too.

**`/study/<id>`, the lesson page:**
- the rendered markdown
- the question, with its answer inside a collapsed `<details>`
- the deep-read links
- prev/next links in delivery order
- Got it / Again buttons, as CSRF-protected forms

**Rendering.** The markdown renderer escapes first and allows http(s) links only. Copy board's `src/web/md.ts` and extend it for headings and fenced code. The page is mobile first and uses the system light/dark setting.

## 6. Non-goals

- Runtime AI generation.
- Quizzes beyond the one recall question.
- Coding exercises, since LeetCode already covers that.
- Multiple users.
