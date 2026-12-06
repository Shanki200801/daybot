import type { MessageRef, OutButton, OutMessage } from "tgnotify/core";
import type { Ctx, Module, Section } from "../../core/module";
import { sendSafe } from "../../core/send";
import { markForwarded, pendingInbox, saveToInbox } from "../inbox";
import { BoardError, boardConfig, boardDigest, createCard, listBoards, patchCard, type BoardInfo } from "./client";

const MAX_TEXT = 4000;
const MAX_CALLBACK_BYTES = 64;
const UNREACHABLE_TOAST = "Board unreachable — try again";

const fits = (data: string) => new TextEncoder().encode(data).length <= MAX_CALLBACK_BYTES;

/** One "move" button per other board (two per row), then Undo. Titles/names are escaped by the transport. */
function buttons(ctx: Ctx, cardId: string, currentBoardId: string, boards: BoardInfo[]): OutButton[][] {
  const moves: OutButton[] = boards
    .filter((b) => b.id !== currentBoardId)
    .filter((b) => {
      const ok = fits(`board:mv:${cardId}:${b.id}`);
      if (!ok) ctx.log(`board: dropped button over 64 bytes: ${b.id}`);
      return ok;
    })
    .map((b) => ({ label: b.name, action: `board:mv:${cardId}:${b.id}` }));
  const rows: OutButton[][] = [];
  for (let i = 0; i < moves.length; i += 2) rows.push(moves.slice(i, i + 2));
  const undo = `board:undo:${cardId}`;
  if (fits(undo)) rows.push([{ label: "↩︎ Undo", action: undo }]);
  else ctx.log(`board: dropped undo button over 64 bytes: ${cardId}`);
  return rows;
}

/** The card already changed; a failed message edit (e.g. "not modified") must not fail the action. */
async function editSafe(ctx: Ctx, ref: MessageRef, msg: OutMessage): Promise<void> {
  try {
    await ctx.transport.edit(ref, msg);
  } catch (e) {
    ctx.log(`board: message edit failed: ${e instanceof Error ? e.message : String(e)}`);
  }
}

async function boardsOrEmpty(ctx: Ctx, cfg: { url: string; token: string }): Promise<BoardInfo[]> {
  try {
    return await listBoards(ctx, cfg);
  } catch {
    return [];
  }
}

const FLUSH_BATCH = 10;
const DOING_MAX = 5;

async function boardSection(ctx: Ctx): Promise<Section | null> {
  const cfg = await boardConfig(ctx);
  if (!cfg) return null;
  const heading = "🗂 Board";
  try {
    const d = await boardDigest(ctx, cfg);
    const lines: string[] = [];
    if (d.doing.length) {
      const more = d.doing.length > DOING_MAX ? ` +${d.doing.length - DOING_MAX} more` : "";
      lines.push(`Doing: ${d.doing.slice(0, DOING_MAX).map((c) => c.title).join(", ")}${more}`);
    }
    const todo = d.todo.filter((t) => t.count > 0);
    if (todo.length) lines.push(`To do: ${todo.map((t) => `${t.board} ${t.count}`).join(" · ")}`);
    return { heading, lines: lines.length ? lines : ["nothing in progress"] };
  } catch (e) {
    if (!(e instanceof BoardError)) throw e;
    ctx.log(`board digest failed: ${e.message}`);
    return { heading, lines: ["⚠️ board unreachable"] };
  }
}

export const boardModule: Module = {
  id: "board",
  title: "Board",
  // Unconfigured, it behaves exactly like the inbox, so it is safe to leave on.
  enabledByDefault: true,
  settings: [
    { key: "url", label: "Board URL", type: "url", help: "Your board's address, e.g. https://board.<you>.workers.dev" },
    { key: "token", label: "Board token", type: "secret" },
  ],
  schedules: [{ id: "flush", every: 5 }],
  async runSchedule(ctx, id) {
    if (id !== "flush") return;
    const cfg = await boardConfig(ctx);
    if (!cfg) return;
    for (const note of await pendingInbox(ctx.env.DB, FLUSH_BATCH)) {
      try {
        await createCard(ctx, cfg, { text: note.text, source: "telegram", external_id: `daybot-inbox:${note.id}` });
      } catch (e) {
        if (!(e instanceof BoardError)) throw e;
        ctx.log(`board flush stopped: ${e.message}`);
        return;
      }
      await markForwarded(ctx.env.DB, [note.id], ctx.now);
    }
  },
  commands: [{
    name: "board",
    description: "What's on your board",
    async run(ctx) {
      const cfg = await boardConfig(ctx);
      const s = cfg ? await boardSection(ctx) : null;
      if (!cfg || !s) return void (await sendSafe(ctx, { text: "Board isn't set up yet — add its URL and token on the setup page." }));
      await sendSafe(ctx, { sections: [{ heading: s.heading, lines: s.lines }], buttons: [[{ label: "Open board", url: `${cfg.url}/b/ideas` }]] });
    },
  }],
  digest: boardSection,
  async onText(ctx, text) {
    const t = text.trim().slice(0, MAX_TEXT);
    if (!t) return;
    const cfg = await boardConfig(ctx);
    if (!cfg) return void (await sendSafe(ctx, { text: `📥 Saved to your inbox (${await saveToInbox(ctx, t)} waiting).` }));
    try {
      const { card, sorted } = await createCard(ctx, cfg, { text: t, source: "telegram" });
      const msg = sorted
        ? `💡 ${card.board}: "${card.title}"`
        : `💡 Ideas: "${card.title}" (couldn't sort it, so it went to Ideas)`;
      const boards = await boardsOrEmpty(ctx, cfg);
      await sendSafe(ctx, { text: msg, buttons: buttons(ctx, card.id, card.board_id, boards) });
    } catch (e) {
      if (!(e instanceof BoardError)) throw e;
      ctx.log(`board capture failed: ${e.message}`);
      const n = await saveToInbox(ctx, t);
      await sendSafe(ctx, { text: `📥 Board unreachable — saved to your inbox (${n} waiting). I'll forward it.` });
    }
  },
  actions: {
    // arg = "<card>:<board>"
    async mv(ctx, arg, inc) {
      const [cardId, boardId] = arg.split(":");
      const cfg = await boardConfig(ctx);
      if (!cardId || !boardId || !cfg) return UNREACHABLE_TOAST;
      try {
        const card = await patchCard(ctx, cfg, cardId, { board_id: boardId });
        const boards = await boardsOrEmpty(ctx, cfg);
        if (inc.kind === "action") {
          await editSafe(ctx, inc.ref, { text: `💡 ${card.board}: "${card.title}"`, buttons: buttons(ctx, card.id, card.board_id, boards) });
        }
        return `Moved to ${card.board}`;
      } catch (e) {
        if (!(e instanceof BoardError)) throw e;
        ctx.log(`board move failed: ${e.message}`);
        return UNREACHABLE_TOAST;
      }
    },
    // arg = "<card>"
    async undo(ctx, arg, inc) {
      const cfg = await boardConfig(ctx);
      if (!arg || !cfg) return UNREACHABLE_TOAST;
      try {
        const card = await patchCard(ctx, cfg, arg, { archived: true });
        if (inc.kind === "action") await editSafe(ctx, inc.ref, { text: `↩︎ Removed "${card.title}"`, buttons: [] });
        return "Removed";
      } catch (e) {
        if (!(e instanceof BoardError)) throw e;
        ctx.log(`board undo failed: ${e.message}`);
        return UNREACHABLE_TOAST;
      }
    },
  },
};
