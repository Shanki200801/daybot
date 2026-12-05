import type { MessageRef, OutMessage } from "tgnotify/core";
import type { Ctx } from "./module";

/** Only absolute http(s) URLs are safe to put in a chat button. */
export function safeUrl(u: unknown): string | undefined {
  if (typeof u !== "string") return undefined;
  try {
    const x = new URL(u.trim());
    return x.protocol === "https:" || x.protocol === "http:" ? x.toString() : undefined;
  } catch {
    return undefined;
  }
}

/** Sends; if the platform rejects the message with buttons (e.g. a bad URL), sends the text alone. */
export async function sendSafe(ctx: Ctx, msg: OutMessage): Promise<MessageRef> {
  try {
    return await ctx.transport.send(msg);
  } catch (err) {
    if (!msg.buttons?.length) throw err;
    ctx.log(`send with buttons failed, retrying without: ${err instanceof Error ? err.message : String(err)}`);
    const { buttons: _drop, ...plain } = msg;
    return ctx.transport.send(plain);
  }
}
