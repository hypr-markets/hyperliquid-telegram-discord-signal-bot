import type { SourceHooks, StopSource } from "./types.ts";

/**
 * Discord, through the trader's own bot (discord.js). The bot only sees servers it was invited to, and needs the
 * Message Content intent switched on in the developer portal. Personal account tokens ("self-bots") break Discord's
 * terms, so the app does not offer them.
 */

export interface DiscordOptions extends SourceHooks {
  token: string;
}

/** Turns discord.js login errors into plain words. */
export function discordError(e: unknown): string {
  const msg = (e as Error)?.message ?? String(e);
  if (/disallowed intents/i.test(msg)) return "Discord refused the bot: switch on Message Content Intent for it in the Discord developer portal (Bot page).";
  if (/invalid token|TokenInvalid|401/i.test(msg)) return "Discord did not accept the bot token. Reset it in the developer portal and paste the new one.";
  return `Discord: ${msg}`;
}

export async function startDiscord(o: DiscordOptions): Promise<StopSource> {
  const { Client, Events, GatewayIntentBits } = await import("discord.js");
  const client = new Client({ intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildMessages, GatewayIntentBits.MessageContent] });
  let stopped = false;
  o.onStatus("connecting");

  client.once(Events.ClientReady, (c) => {
    const servers = c.guilds.cache.size;
    o.onStatus("connected", `${c.user.tag} in ${servers} server${servers === 1 ? "" : "s"}`);
    o.log(`Connected to Discord as ${c.user.tag} (${servers} server${servers === 1 ? "" : "s"})`);
    if (!servers) o.log("The bot is not in any server yet. Invite it with the link from the developer portal (OAuth2 > URL Generator).", "warn");
  });
  client.on(Events.ShardDisconnect, () => {
    if (!stopped) o.onStatus("error", "Disconnected from Discord, reconnecting");
  });
  client.on(Events.ShardResume, () => o.onStatus("connected", client.user?.tag));
  client.on(Events.Error, (e) => o.onStatus("error", discordError(e)));
  client.on(Events.MessageCreate, (m) => {
    if (m.author?.id === client.user?.id) return;
    // Many signal bots post embeds: read their title, text and fields too.
    const parts: string[] = [m.content];
    for (const e of m.embeds) {
      parts.push(e.title ?? "", e.description ?? "");
      for (const f of e.fields) parts.push(`${f.name} ${f.value}`);
    }
    const text = parts.filter(Boolean).join("\n").trim();
    if (!text) return;
    const ch = m.channel as { name?: string; parentId?: string | null; isThread?: () => boolean };
    o.onMessage({
      id: `dc:${m.id}`,
      time: m.createdTimestamp,
      text,
      chat: { id: m.channelId, altId: ch.isThread?.() ? (ch.parentId ?? undefined) : undefined, title: ch.name ? `#${ch.name}` : m.channelId },
    });
  });

  try {
    await client.login(o.token);
  } catch (e) {
    const reason = discordError(e);
    o.onStatus("error", reason);
    o.onFatal(reason);
    await client.destroy().catch(() => undefined);
    return () => o.onStatus("off");
  }

  return async () => {
    stopped = true;
    await client.destroy().catch(() => undefined);
    o.onStatus("off");
  };
}
