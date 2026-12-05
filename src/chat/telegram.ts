import type { Transport } from "tgnotify/core";
import { TelegramTransport } from "tgnotify/telegram";
import type { Store } from "../core/store";
import type { Deps, Env } from "../env";

/** deps.transport when injected (tests); otherwise Telegram from the owner's stored settings. */
export async function transportFor(_env: Env, store: Store, deps: Deps): Promise<Transport> {
  if (deps.transport) return deps.transport;
  const token = await store.getSecret("telegram.token");
  const webhookSecret = await store.getSecret("telegram.webhook_secret");
  if (!token || !webhookSecret) return unconfigured;
  const chatId = (await store.get("telegram", "chat_id")) ?? undefined;
  return new TelegramTransport({ token, webhookSecret, chatId: chatId || undefined });
}

/** Stands in until the bot is set up: sending fails loudly, parsing accepts nothing. */
const unconfigured: Transport = {
  name: "none",
  capabilities: { freeText: true, maxButtonsPerRow: 8 },
  send: async () => { throw new Error("telegram is not set up yet"); },
  edit: async () => { throw new Error("telegram is not set up yet"); },
  parse: async () => null,
  ack: async () => {},
};
