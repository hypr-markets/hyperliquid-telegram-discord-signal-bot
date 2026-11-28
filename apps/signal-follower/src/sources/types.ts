/** A chat message (or webhook call) that may hold a signal. */
export interface IncomingMessage {
  /** Unique per message, used to skip duplicates: "tg:-1001234:56", "dc:1234567890", "wh:abc". */
  id: string;
  /** When the message was sent (ms). */
  time: number;
  text: string;
  /** Where it came from. Telegram: chat id and @username. Discord: channel id (and the parent channel for threads). */
  chat: { id: string; altId?: string; username?: string; title?: string };
}

/** What the strategy did with a message. The webhook sends this back as its response. */
export interface Outcome {
  status: "queued" | "ignored" | "duplicate" | "blocked";
  /** The signal as read ("Long ETH · SL 3650"). */
  parsed?: string;
  reason?: string;
}

export type SourceState = "off" | "connecting" | "connected" | "error";

export interface SourceHooks {
  onMessage(msg: IncomingMessage): Outcome;
  onStatus(state: SourceState, detail?: string): void;
  /** A problem that will not fix itself (bad token, port in use): the bot stops with this reason. */
  onFatal(reason: string): void;
  log(message: string, level?: "info" | "warn" | "error"): void;
}

/** Stops a running source. */
export type StopSource = () => Promise<void> | void;
