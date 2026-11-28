import type { SignalConfig } from "../strategy.ts";
import { startDiscord } from "./discord.ts";
import { startTelegram } from "./telegram.ts";
import type { SourceHooks, StopSource } from "./types.ts";
import { startWebhook } from "./webhook.ts";

export type { IncomingMessage, Outcome, SourceHooks, SourceState, StopSource } from "./types.ts";

/** Extra hooks the Telegram source needs to keep its place across restarts. */
export interface SourceExtras {
  getOffset(): number;
  setOffset(n: number): void;
}

/** Starts whichever source the settings chose. Tests pass their own function instead. */
export type SourceStarter = (c: SignalConfig, hooks: SourceHooks & SourceExtras) => Promise<StopSource>;

export const startSource: SourceStarter = async (c, hooks) => {
  if (c.source === "telegram-bot") return startTelegram({ ...hooks, token: c.telegramToken });
  if (c.source === "discord-bot") return startDiscord({ ...hooks, token: c.discordToken });
  const { stop } = await startWebhook({ ...hooks, port: c.webhookPort, secret: c.webhookSecret });
  return stop;
};
