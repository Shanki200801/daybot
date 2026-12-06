import type { Ctx, Module } from "../core/module";
import { sendSafe } from "../core/send";

const MAX_TEXT = 4000;
const LIST_LIMIT = 20;

export interface InboxItem { id: number; text: string; createdAt: number }

/** Oldest first: notes still waiting to be forwarded to the board. */
export async function pendingInbox(db: D1Database, limit: number): Promise<InboxItem[]> {
  const { results } = await db.prepare("SELECT id, text, created_at FROM inbox WHERE forwarded_at IS NULL ORDER BY id LIMIT ?")
    .bind(limit).all<{ id: number; text: string; created_at: number }>();
  return results.map((r) => ({ id: r.id, text: r.text, createdAt: r.created_at }));
}

export async function markForwarded(db: D1Database, ids: number[], now: Date): Promise<void> {
  if (!ids.length) return;
  await db.prepare(`UPDATE inbox SET forwarded_at = ? WHERE id IN (${ids.map(() => "?").join(",")})`).bind(now.getTime(), ...ids).run();
}

async function waiting(ctx: Ctx): Promise<number> {
  return (await ctx.env.DB.prepare("SELECT COUNT(*) AS n FROM inbox WHERE forwarded_at IS NULL").first<{ n: number }>())?.n ?? 0;
}

/** Stores a note and returns how many are waiting. Empty text is ignored (returns the current count). */
export async function saveToInbox(ctx: Ctx, text: string): Promise<number> {
  const t = text.trim().slice(0, MAX_TEXT);
  if (t) await ctx.env.DB.prepare("INSERT INTO inbox (text, created_at) VALUES (?, ?)").bind(t, ctx.now.getTime()).run();
  return waiting(ctx);
}

/** Anything typed to the bot that isn't a command. Kept here until the board is connected. */
export const inboxModule: Module = {
  id: "inbox",
  title: "Inbox",
  enabledByDefault: true,
  settings: [],
  commands: [{
    name: "inbox",
    description: "Notes waiting for the board",
    async run(ctx) {
      const items = await pendingInbox(ctx.env.DB, LIST_LIMIT);
      if (!items.length) return void (await sendSafe(ctx, { text: "📥 Your inbox is empty." }));
      const n = await waiting(ctx);
      const more = n > items.length ? `\n…and ${n - items.length} more` : "";
      await sendSafe(ctx, { title: `📥 Inbox (${n} waiting)`, text: items.map((i) => `• ${i.text}`).join("\n") + more });
    },
  }],
  async onText(ctx, text) {
    const t = text.trim().slice(0, MAX_TEXT);
    if (!t) return;
    await sendSafe(ctx, { text: `📥 Saved to your inbox (${await saveToInbox(ctx, t)} waiting).` });
  },
  async digest(ctx) {
    const n = await waiting(ctx);
    if (!n) return null;
    return { heading: "📥 Inbox", lines: [`${n} note${n === 1 ? "" : "s"} waiting — /inbox to see ${n === 1 ? "it" : "them"}`] };
  },
};
