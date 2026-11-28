import type { SourceHooks, StopSource } from "./types.ts";

/**
 * Telegram Bot API, long polling (https://core.telegram.org/bots/api#getupdates). The bot reads every message in
 * groups and channels it is a member (channels: an admin) of. Nothing is sent back to Telegram.
 */

interface TgChat {
  id: number;
  type: string;
  title?: string;
  username?: string;
}
interface TgMessage {
  message_id: number;
  date: number;
  chat: TgChat;
  text?: string;
  caption?: string;
}
interface TgUpdate {
  update_id: number;
  message?: TgMessage;
  channel_post?: TgMessage;
}
interface TgResponse<T> {
  ok: boolean;
  result?: T;
  error_code?: number;
  description?: string;
}

export interface TelegramOptions extends SourceHooks {
  token: string;
  /** Next update id to ask for, saved across restarts so old messages are not read twice. */
  getOffset(): number;
  setOffset(offset: number): void;
  /** For tests. */
  fetchImpl?: typeof fetch;
  /** Seconds Telegram holds a poll open (25 by default). */
  pollSeconds?: number;
}

export async function startTelegram(o: TelegramOptions): Promise<StopSource> {
  const f = o.fetchImpl ?? fetch;
  const base = `https://api.telegram.org/bot${o.token}`;
  const stopper = new AbortController();
  let stopped = false;
  const poll = o.pollSeconds ?? 25;

  const call = async <T>(method: string, query: string, timeoutMs: number): Promise<TgResponse<T>> => {
    const signal = AbortSignal.any([stopper.signal, AbortSignal.timeout(timeoutMs)]);
    const res = await f(`${base}/${method}${query}`, { signal });
    return (await res.json()) as TgResponse<T>;
  };

  const fatalFor = (r: TgResponse<unknown>): string | null => {
    if (r.error_code === 401 || r.error_code === 404) return "Telegram did not accept the bot token. Copy it again from @BotFather.";
    return null;
  };

  o.onStatus("connecting");
  const loop = async () => {
    let failures = 0;
    let name = "";
    while (!stopped) {
      try {
        if (!name) {
          const me = await call<{ username: string }>("getMe", "", 15_000);
          const fatal = fatalFor(me);
          if (fatal) {
            o.onStatus("error", fatal);
            o.onFatal(fatal);
            return;
          }
          if (!me.ok || !me.result) throw new Error(me.description ?? "Telegram did not answer");
          name = `@${me.result.username}`;
          o.log(`Connected to Telegram as ${name}`);
        }
        const q = `?offset=${o.getOffset()}&timeout=${poll}&allowed_updates=${encodeURIComponent(JSON.stringify(["message", "channel_post"]))}`;
        const r = await call<TgUpdate[]>("getUpdates", q, (poll + 15) * 1000);
        if (!r.ok) {
          const fatal = fatalFor(r);
          if (fatal) {
            o.onStatus("error", fatal);
            o.onFatal(fatal);
            return;
          }
          if (r.error_code === 409) throw new Error("Another program is reading this bot's messages (or a webhook is set on it). Telegram allows one reader per bot.");
          throw new Error(r.description ?? `Telegram error ${r.error_code}`);
        }
        failures = 0;
        o.onStatus("connected", name);
        for (const u of r.result ?? []) {
          o.setOffset(u.update_id + 1);
          const m = u.channel_post ?? u.message;
          const text = m?.text ?? m?.caption;
          if (!m || !text) continue;
          o.onMessage({
            id: `tg:${m.chat.id}:${m.message_id}`,
            time: m.date * 1000,
            text,
            chat: { id: String(m.chat.id), username: m.chat.username, title: m.chat.title ?? m.chat.username ?? m.chat.type },
          });
        }
      } catch (e) {
        if (stopped) return;
        failures++;
        const msg = (e as Error).name === "TimeoutError" ? "Telegram did not answer in time" : (e as Error).message;
        o.onStatus("error", msg);
        if (failures === 1 || failures % 10 === 0) o.log(`Telegram: ${msg}. Trying again.`, "warn");
        await pause(Math.min(30_000, 1000 * 2 ** Math.min(failures, 5)), stopper.signal);
      }
    }
  };
  const running = loop();

  return async () => {
    stopped = true;
    stopper.abort();
    await running.catch(() => undefined);
    o.onStatus("off");
  };
}

/** Waits `ms`, or less if `signal` aborts. */
function pause(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) return resolve();
    const t = setTimeout(done, ms);
    function done() {
      clearTimeout(t);
      signal.removeEventListener("abort", done);
      resolve();
    }
    signal.addEventListener("abort", done);
  });
}

/** True when a Telegram chat is in the allowed list (ids like -1001234567890 or @usernames, comma or space separated). */
export function telegramChatAllowed(list: string[], chat: { id: string; username?: string }): boolean {
  const user = chat.username?.toLowerCase();
  const name = (x: string) => x.replace(/^https?:\/\/t\.me\//i, "").replace(/^@/, "").toLowerCase();
  return list.some((x) => x === chat.id || (user != null && name(x) === user));
}
