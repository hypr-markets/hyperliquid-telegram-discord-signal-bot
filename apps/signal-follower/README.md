# Hypr Signal Follower

A free desktop app for Mac, Windows and Linux that reads trade signals from a Telegram or Discord channel (or a
local webhook) and places them on Hyperliquid perps, inside limits you set. Made by Hypr Markets. MIT licensed.

## What it does

- Listens to **your Telegram bot**, **your Discord bot**, or a **webhook on your own computer**.
- Reads each message. Clear signals become orders; anything unclear is skipped and listed with the reason.
- Places the trade with your size, leverage cap, position limit and coin list.
- Keeps the signal's stop loss and targets **on Hyperliquid** as reduce-only trigger orders, so they work while the
  app or your computer is off. With several targets, the position is split evenly across them.
- Notices when a stop or target fires and cancels the orders that are left.

Messages it understands (any letter case, with emojis and line breaks):

```
LONG BTC
#ETH SHORT entry 3500-3550 SL 3650 TP1 3400 TP2 3300 leverage 10x
Buy $SOL @ 150 stop 140 targets 160, 170
BTCUSDT Long Entry: 60000 Stoploss: 58000 Take-Profit: 62000
close ETH
Close all
```

Tickers like `BTCUSDT`, `ETH-PERP`, `#SOL/USDT`, `BTCUSDT.P` and `1000PEPE` (kPEPE on Hyperliquid) are mapped to
Hyperliquid perps. Messages that mention two coins, both long and short, a coin Hyperliquid does not list, prices
that do not fit together (a stop above the entry of a long), partial closes, stop moves or result updates
("TP1 hit") are skipped, never guessed at.

## Sources and their limits

| Source | Works where | Notes |
| --- | --- | --- |
| Telegram bot | Chats your bot is in: your own channel or group, or a group where an admin adds it | Channels need the bot as an admin. Uses the Telegram Bot API (long polling); nothing is posted. |
| Discord bot | Servers your bot was invited to (you need Manage Server there, or the owner invites it) | Needs the Message Content intent. |
| Webhook | Anything that can send an HTTP POST: TradingView alerts, Zapier, Make, your scripts | Listens on 127.0.0.1 only. Reach it from outside through a tunnel you run. |

**Why no "log in with your Discord account" to read other people's servers?** Automating a personal account
(a "self-bot") breaks Discord's terms of service and can get the account banned, so the app does not offer it.
Ask the server owner to add your bot, or to forward signals to a channel you control.

**Telegram channels you do not run.** A bot can only read chats it is a member of. Reading a channel through your own
Telegram account (no bot needed) is planned for a later version.

Only messages from the chats or channels you allow are followed. Start with the list empty in practice mode: the
activity log names every chat the bot sees, with the id to add.

## Set up a Telegram bot

1. In Telegram, open **@BotFather**, send `/newbot`, pick a name and a username.
2. Copy the token it gives you (`123456789:AAE...`) into **Telegram bot token**.
3. Add the bot to your channel as an **admin** (Channel > Administrators > Add admin). For a group, add it as a
   member and, in @BotFather, turn **Group Privacy** off (`/setprivacy` > Disable) so it sees every message.
4. Put the channel's `@username` or its id (`-100...`) in **Allowed chats**.

Only one program can read a bot's messages at a time. If another bot framework or a webhook uses the same token, the
app shows an error: create a separate bot for it.

## Set up a Discord bot

1. Go to the [Discord Developer Portal](https://discord.com/developers/applications) > **New Application**.
2. **Bot** page: **Reset Token** and copy it into **Discord bot token**. On the same page switch on
   **Message Content Intent**.
3. **OAuth2 > URL Generator**: tick `bot`, then the permissions **View Channels** and **Read Message History**. Open
   the link and add the bot to the server.
4. In Discord, turn on Developer Mode (Settings > Advanced), right-click the signal channel > **Copy Channel ID**, and
   paste it into **Allowed channel IDs**. Threads inside an allowed channel are followed too.

Messages from other bots and embeds (title, text and fields) are read, since many signal services post that way.

## Webhook format

```
POST http://127.0.0.1:7777/?key=YOUR_SECRET
Content-Type: text/plain

#ETH SHORT entry 3500 SL 3650 TP 3400
```

or JSON, with an optional `id` so a retried request is not traded twice:

```
POST http://127.0.0.1:7777/
X-Hypr-Key: YOUR_SECRET
Content-Type: application/json

{"text": "LONG BTC SL 58000", "id": "alert-123"}
```

The secret can also go in `Authorization: Bearer YOUR_SECRET`. The answer says what happened:
`{"ok": true, "status": "queued", "parsed": "Long BTC · SL 58000"}`, or `"status": "ignored"` with a `reason`.

TradingView cannot reach your computer directly: run a tunnel (for example `cloudflared tunnel --url
http://127.0.0.1:7777` or `ngrok http 7777`) and use the tunnel's URL with `?key=YOUR_SECRET` in the alert's webhook
field. Anyone with the URL and the secret can trade on your account, so keep both private.

## Settings

- **Size per signal**: a fixed USDC margin, or a % of your account value. Position value = margin × leverage.
- **Leverage / Use the signal's leverage / Highest leverage**: signal leverage is used when you allow it, but never
  above your highest leverage (or the market's maximum).
- **Most open signal positions**: new signals are skipped while this many are open or waiting.
- **Entry**: market order right away, or a limit order at the signal's entry (the near edge of an entry zone),
  cancelled if not filled within the minutes you set.
- **Use the signal's stop loss and targets** and **Stop loss when the signal has none** (0 = none).
- **Signal against an open position**: close it and open the new side, or ignore the new signal.
- **Ignore messages older than**: skips stale messages after a restart or a slow connection.
- **Only these coins**: an allow-list of perps.

The app only closes positions it opened. A position you opened by hand on the same coin is left alone (and new
signals on that coin are skipped).

## Download

- Mac: [Hypr-Signal-Follower-mac.dmg](https://github.com/hypr-markets/hypr-signal-follower/releases/latest/download/Hypr-Signal-Follower-mac.dmg)
- Windows: [Hypr-Signal-Follower-windows-setup.exe](https://github.com/hypr-markets/hypr-signal-follower/releases/latest/download/Hypr-Signal-Follower-windows-setup.exe)
- Linux: [Hypr-Signal-Follower-linux.AppImage](https://github.com/hypr-markets/hypr-signal-follower/releases/latest/download/Hypr-Signal-Follower-linux.AppImage)

The builds are not code-signed yet. On Windows, if SmartScreen warns you, choose **More info**, then **Run anyway**.
On a Mac, open the app once, choose **Done** when macOS says it cannot verify it, then go to **System Settings >
Privacy & Security** and choose **Open Anyway**.

## Connecting your Hyperliquid account

The app makes its own **trading key** on your computer and stores it encrypted with your operating system's key store.
You approve that key once on [app.hypr.markets/tools/connect](https://app.hypr.markets/tools/connect) with your
wallet. A trading key can place and cancel orders but **cannot withdraw** your funds. You can remove it at any time on
Hyperliquid. Bot tokens and the webhook secret are stored encrypted the same way.

## Fees

Every live order includes the **0.05% Hypr Markets builder fee** (builder address
`0xeA6Ffd17204a06133a91482B15A185CfAD5E743a`), on top of Hyperliquid's own trading fees. It keeps this app free. You
approve the fee when you connect, and the app shows the fees paid. Practice mode charges nothing real.

## Practice mode

Practice mode uses live Hyperliquid prices and pretend money, with Hyperliquid's fees and the builder fee included.
Nothing is signed or sent. Run your signal source in practice mode first and check on the activity table how each
message was read before you go live.

## Build from source

```
npm install
node scripts/build-app.mjs signal-follower
npx electron apps/signal-follower
```

Tests: `npx vitest run apps/signal-follower`.

## Risks

- Signal providers can be wrong, late, or malicious. Anyone who can post in the chats you allow can open trades on
  your account, within your limits. Keep the allow-lists tight.
- The app acts automatically, without asking you, as soon as a message reads as a signal. A message it reads
  differently from what the author meant can place a trade you did not expect.
- Stop losses are market orders when triggered and can fill worse than their price in fast markets. With leverage
  you can lose more than the margin per signal. Liquidation is possible.
- Pressing Stop cancels the app's orders, including the stop losses and targets of open positions. Close the
  positions or set new stops yourself, or turn on closing positions on stop in the safety settings.
- Messages that arrive while the app is closed are skipped if they are older than your age limit.
- Nothing here is financial advice. Past signals do not predict future results.

## License

MIT
