import type { OutButton } from "tgnotify/core";
import type { Ctx, Module } from "../../core/module";
import { sendSafe } from "../../core/send";
import { saveToInbox } from "../inbox";
import { BoardError, boardConfig, createCard, listBoards, patchCard, type BoardInfo } from "./client";

const MAX_TEXT = 4000;
const MAX_CALLBACK_BYTES = 64;
const UNREACHABLE_TOAST = "Board unreachable — try again";

const fits = (data: string) => new TextEncoder().encode(data).length <= MAX_CALLBACK_BYTES;

/** One "move" button per other board (two per row), then Undo. Titles/names are escaped by the transport. */
function buttons(cardId: string, currentBoardId: string, boards: BoardInfo[]): OutButton[][] {
  const moves: OutButton[] = boards
    .filter((b) => b.id !== currentBoardId)
    .map((b) => ({ label: b.name, action: `board:mv:${cardId}:${b.id}` }))
    .filter((b) => fits(b.action));
  const rows: OutButton[][] = [];
  for (let i = 0; i < moves.length; i += 2) rows.push(moves.slice(i, i + 2));
  const undo = `board:undo:${cardId}`;
  if (fits(undo)) rows.push([{ label: "↩︎ Undo", action: undo }]);
  return rows;
}

async function boardsOrEmpty(ctx: Ctx, cfg: { url: string; token: string }): Promise<BoardInfo[]> {
  try {
    return await listBoards(ctx, cfg);
  } catch {
    return [];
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
      await sendSafe(ctx, { text: msg, buttons: buttons(card.id, card.board_id, boards) });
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
          await ctx.transport.edit(inc.ref, { text: `💡 ${card.board}: "${card.title}"`, buttons: buttons(card.id, card.board_id, boards) });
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
        if (inc.kind === "action") await ctx.transport.edit(inc.ref, { text: `↩︎ Removed "${card.title}"`, buttons: [] });
        return "Removed";
      } catch (e) {
        if (!(e instanceof BoardError)) throw e;
        ctx.log(`board undo failed: ${e.message}`);
        return UNREACHABLE_TOAST;
      }
    },
  },
};
