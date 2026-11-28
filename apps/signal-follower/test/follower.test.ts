import { createServer } from "node:net";
import { describe, expect, it } from "vitest";
import { BotEngine, PaperExchange, type RiskLimits } from "@hypr/core";
import { fakeMarket } from "../../../packages/core/test/fixtures.ts";
import { signalApp } from "../src/app.ts";
import type { IncomingMessage, Outcome, SourceExtras, SourceHooks } from "../src/sources/index.ts";
import { discordError, startDiscord } from "../src/sources/discord.ts";
import { startTelegram } from "../src/sources/telegram.ts";
import { readWebhookBody, startWebhook } from "../src/sources/webhook.ts";
import { SignalStrategy, splitTargets, validateSignals, type SignalConfig } from "../src/strategy.ts";

const RISK: RiskLimits = { maxLossUsd: 0, maxOrderUsd: 0, maxPositionUsd: 0, closeOnStop: false };
const TOKEN = "123456789:AAEabcdefghijklmnopqrstuvwxyz012345";
const base: SignalConfig = { ...signalApp.defaults, telegramToken: TOKEN, telegramChats: "@signals", sizeUsd: 100, leverage: 5, maxLeverage: 20, maxPositions: 3, defaultSlPct: 0 };

/** Runs the app on practice money with a fake source; `send` delivers a chat message as Telegram would. */
async function harness(over: Partial<SignalConfig> = {}, opts: { now?: () => number } = {}) {
  let hooks!: SourceHooks & SourceExtras;
  const strat = new SignalStrategy(async (_c, h) => {
    hooks = h;
    h.onStatus("connected", "fake");
    return () => h.onStatus("off");
  });
  const { info, market } = await fakeMarket();
  const paper = new PaperExchange(market, 10_000);
  const engine = new BotEngine({ app: { ...signalApp, create: () => strat }, exchange: paper, market, now: opts.now });
  await engine.start({ ...base, ...over }, RISK);
  let n = 0;
  const send = (text: string, extra: Partial<IncomingMessage> = {}): Outcome => hooks.onMessage({ id: `tg:-100:${++n}`, time: (opts.now ?? Date.now)(), text, chat: { id: "-100", username: "signals", title: "Signals" }, ...extra });
  const position = async (coin: string) => (await paper.account()).positions.find((p) => p.coin === coin)?.size ?? 0;
  const triggers = async (coin: string) => (await paper.openOrders()).filter((o) => o.coin === coin && o.trigger);
  const metric = (label: string) => engine.status().strategy.metrics?.find((m) => m.label === label)?.value;
  const lastRow = () => engine.status().strategy.tables![0]!.rows[0]!;
  return { engine, paper, info, send, position, triggers, metric, lastRow, strat };
}

describe("following signals on practice money", () => {
  it("opens at market with the signal's leverage and places the stop loss and split targets", async () => {
    const h = await harness();
    expect(h.send("#ETH SHORT entry 3990-4010 SL 4100 TP1 3900 TP2 3800 leverage 10x").status).toBe("queued");
    await h.engine.tick();
    // 100 USDC margin × 10x / 4000 = 0.25 ETH.
    expect(await h.position("ETH")).toBeCloseTo(-0.25, 6);
    const t = await h.triggers("ETH");
    const sl = t.find((o) => o.trigger!.tpsl === "sl")!;
    expect(sl).toMatchObject({ side: "buy", size: 0.25, reduceOnly: true, trigger: { px: 4100, tpsl: "sl" } });
    const tps = t.filter((o) => o.trigger!.tpsl === "tp").map((o) => [o.trigger!.px, o.size]);
    expect(tps).toEqual([
      [3900, 0.125],
      [3800, 0.125],
    ]);
    expect(h.metric("Executed")).toBe("1");
    expect(h.metric("Open signal positions")).toBe("1 / 3");
    expect(h.lastRow()[2]).toBe("Short ETH · entry 3990-4010 · SL 4100 · TP 3900, 3800 · 10x");
    expect(String(h.lastRow()[3])).toMatch(/^Sold 0.25 ETH-PERP/);
    expect(h.engine.status().strategy.headline).toBe("Listening to Telegram · 1 signal today");
  });

  it("caps the signal's leverage at the highest leverage", async () => {
    const h = await harness({ maxLeverage: 3, leverage: 2 });
    h.send("LONG ETH leverage 20x");
    await h.engine.tick();
    expect(await h.position("ETH")).toBeCloseTo(0.075, 6); // 100 × 3 / 4000
    expect((await h.paper.account()).positions[0]!.leverage).toBe(3);
    expect(String(h.lastRow()[3])).toMatch(/3x \(signal asked 20x, capped\)/);
  });

  it("uses its own leverage and the default stop loss when the signal has none", async () => {
    const h = await harness({ useSignalLeverage: false, leverage: 4, defaultSlPct: 5 });
    h.send("Buy BTC 10x");
    await h.engine.tick();
    expect(await h.position("BTC")).toBeCloseTo(0.004, 6); // 100 × 4 / 100000
    const [sl] = await h.triggers("BTC");
    expect(sl).toMatchObject({ side: "sell", trigger: { px: 95_000, tpsl: "sl" } });
  });

  it("closes on a close signal and cancels the stop and targets", async () => {
    const h = await harness();
    h.send("#ETH LONG SL 3800 TP 4200");
    await h.engine.tick();
    expect(await h.position("ETH")).toBeGreaterThan(0);
    expect(await h.triggers("ETH")).toHaveLength(2);
    h.send("close ETH");
    await h.engine.tick();
    expect(await h.position("ETH")).toBe(0);
    expect(await h.triggers("ETH")).toHaveLength(0);
    expect(h.lastRow()[3]).toBe("Closed long ETH-PERP");
    h.send("close BTC");
    await h.engine.tick();
    expect(h.lastRow()[3]).toMatch(/no BTC-PERP position from this app/);
  });

  it("closes everything on close all", async () => {
    const h = await harness();
    h.send("LONG BTC");
    h.send("SHORT ETH");
    await h.engine.tick();
    expect(h.metric("Open signal positions")).toBe("2 / 3");
    h.send("Close all");
    await h.engine.tick();
    expect(await h.position("BTC")).toBe(0);
    expect(await h.position("ETH")).toBe(0);
    expect(h.metric("Open signal positions")).toBe("0 / 3");
  });

  it("skips new signals once the position limit is reached", async () => {
    const h = await harness({ maxPositions: 1 });
    h.send("LONG BTC");
    h.send("LONG ETH");
    await h.engine.tick();
    expect(await h.position("BTC")).toBeGreaterThan(0);
    expect(await h.position("ETH")).toBe(0);
    expect(h.lastRow()[3]).toMatch(/1 signal position already open \(your limit is 1\)/);
    expect(h.metric("Ignored")).toBe("1");
  });

  it("reverses on an opposite signal, or ignores it if asked", async () => {
    const h = await harness();
    h.send("LONG ETH SL 3800");
    await h.engine.tick();
    h.send("SHORT ETH SL 4200");
    await h.engine.tick();
    expect(await h.position("ETH")).toBeLessThan(0);
    const t = await h.triggers("ETH");
    expect(t).toHaveLength(1);
    expect(t[0]).toMatchObject({ side: "buy", trigger: { px: 4200 } });
    expect(String(h.lastRow()[3])).toMatch(/^Closed long ETH-PERP; Sold/);

    const g = await harness({ opposite: "ignore" });
    g.send("LONG ETH");
    await g.engine.tick();
    g.send("SHORT ETH");
    await g.engine.tick();
    expect(await g.position("ETH")).toBeGreaterThan(0);
    expect(g.lastRow()[3]).toMatch(/against the open long/);
  });

  it("notices a stop loss that fired and cancels the leftover targets", async () => {
    const h = await harness();
    h.send("#ETH LONG SL 3900 TP 4100, 4200");
    await h.engine.tick();
    expect(await h.triggers("ETH")).toHaveLength(3);
    h.info.mids.ETH = 3890;
    await h.engine.tick();
    expect(await h.position("ETH")).toBe(0);
    expect(await h.triggers("ETH")).toHaveLength(0);
    expect(h.metric("Open signal positions")).toBe("0 / 3");
  });

  it("waits for a limit entry, then protects it; cancels it when the time runs out", async () => {
    let now = Date.now();
    const h = await harness({ entryMode: "limit", limitMinutes: 10 }, { now: () => now });
    h.send("#ETH LONG entry 3950-3960 SL 3850 TP 4100");
    await h.engine.tick();
    expect(await h.position("ETH")).toBe(0);
    const resting = (await h.paper.openOrders()).find((o) => !o.trigger)!;
    expect(resting).toMatchObject({ side: "buy", price: 3960 });
    expect(h.engine.status().strategy.tables![1]!.rows[0]![2]).toBe("Waiting for entry");
    h.info.mids.ETH = 3955;
    await h.engine.tick();
    expect(await h.position("ETH")).toBeGreaterThan(0);
    expect(await h.triggers("ETH")).toHaveLength(2);
    expect(String(h.lastRow()[3])).toMatch(/^Entry filled/);

    h.send("#BTC SHORT entry 101000 SL 103000");
    await h.engine.tick();
    expect((await h.paper.openOrders()).some((o) => o.coin === "BTC" && !o.trigger)).toBe(true);
    now += 11 * 60_000;
    await h.engine.tick();
    expect((await h.paper.openOrders()).some((o) => o.coin === "BTC")).toBe(false);
    expect(String(h.lastRow()[3])).toMatch(/not reached within 10 min/);
  });

  it("drops duplicates, old messages, other chats, coins off the list and unreadable messages", async () => {
    const h = await harness({ allowedCoins: "BTC" });
    const first = h.send("LONG BTC", { id: "tg:-100:77" });
    expect(first.status).toBe("queued");
    expect(h.send("LONG BTC", { id: "tg:-100:77" }).status).toBe("duplicate");
    expect(h.send("LONG BTC", { time: Date.now() - 600_000 })).toMatchObject({ status: "ignored", reason: expect.stringMatching(/old/) });
    expect(h.send("LONG BTC", { chat: { id: "-999", title: "Someone else" } }).status).toBe("blocked");
    expect(h.send("SHORT ETH")).toMatchObject({ status: "ignored", reason: "ETH is not in your coin list" });
    expect(h.send("gm everyone")).toMatchObject({ status: "ignored", reason: expect.stringMatching(/direction/) });
    await h.engine.tick();
    expect(await h.position("BTC")).toBeGreaterThan(0);
    expect(h.metric("Messages received")).toBe("4"); // duplicates and other chats are not counted
    expect(h.metric("Executed")).toBe("1");
    expect(h.metric("Ignored")).toBe("3");
  });

  it("refuses a signal whose entry is far from the price (wrong coin)", async () => {
    const h = await harness();
    h.send("#ETH LONG entry 1800 SL 1700 TP 1900");
    await h.engine.tick();
    expect(await h.position("ETH")).toBe(0);
    expect(h.lastRow()[3]).toMatch(/far from the ETH-PERP price/);
  });
});

describe("settings and helpers", () => {
  it("validates tokens, secrets and the order minimum", async () => {
    const { market } = await fakeMarket();
    expect(await validateSignals(base, market)).toEqual([]);
    expect((await validateSignals({ ...base, telegramToken: "nope" }, market)).join()).toMatch(/BotFather/);
    expect((await validateSignals({ ...base, source: "webhook", webhookSecret: "short" }, market)).join()).toMatch(/secret/);
    expect((await validateSignals({ ...base, sizeUsd: 1, leverage: 2 }, market)).join()).toMatch(/minimum/);
    expect((await validateSignals({ ...base, leverage: 30, maxLeverage: 20 }, market)).join()).toMatch(/Leverage/);
    expect((await validateSignals({ ...base, allowedCoins: "BTC, DOGE" }, market)).join()).toMatch(/DOGE is not a Hyperliquid perp/);
  });

  it("splits targets evenly and drops pieces under $10", () => {
    expect(splitTargets(0.25, [3900, 3800], 4)).toEqual([
      [3900, 0.125],
      [3800, 0.125],
    ]);
    expect(splitTargets(3.5, [10, 11, 12], 2)).toEqual([
      [10, 1.16],
      [11, 1.16],
      [12, 1.18],
    ]);
    expect(splitTargets(1, [10, 11, 12], 2)).toEqual([[10, 1]]);
    // A $15 BTC position cannot be split into two pieces of at least $10.
    expect(splitTargets(0.00015, [101_000, 102_000], 5)).toEqual([[101_000, 0.00015]]);
  });

  it("reads webhook bodies as text or JSON", () => {
    expect(readWebhookBody("LONG BTC", "text/plain")).toEqual({ text: "LONG BTC" });
    expect(readWebhookBody('{"text":"SHORT ETH","id":42}', "application/json")).toEqual({ text: "SHORT ETH", id: "42" });
    expect(readWebhookBody('{"message":"close all"}', undefined)).toEqual({ text: "close all", id: undefined });
  });
});

async function freePort(): Promise<number> {
  return new Promise((resolve) => {
    const s = createServer();
    s.listen(0, "127.0.0.1", () => {
      const port = (s.address() as { port: number }).port;
      s.close(() => resolve(port));
    });
  });
}

describe("sources", () => {
  it("webhook: accepts signals with the secret on 127.0.0.1 and trades them", async () => {
    const port = await freePort();
    const { info, market } = await fakeMarket();
    void info;
    const paper = new PaperExchange(market, 10_000);
    const engine = new BotEngine({ app: signalApp, exchange: paper, market });
    await engine.start({ ...base, source: "webhook", webhookPort: port, webhookSecret: "correct-horse-battery" }, RISK);
    try {
      const url = `http://127.0.0.1:${port}/`;
      const denied = await fetch(url, { method: "POST", body: "LONG BTC" });
      expect(denied.status).toBe(401);
      const r1 = await fetch(`${url}?key=correct-horse-battery`, { method: "POST", body: "LONG BTC SL 95000" });
      expect(await r1.json()).toMatchObject({ ok: true, status: "queued", parsed: "Long BTC · SL 95000" });
      const r2 = await fetch(url, { method: "POST", headers: { "content-type": "application/json", "x-hypr-key": "correct-horse-battery" }, body: JSON.stringify({ text: "hello", id: "a1" }) });
      expect(await r2.json()).toMatchObject({ ok: false, status: "ignored" });
      await engine.tick();
      expect((await paper.account()).positions.find((p) => p.coin === "BTC")!.size).toBeGreaterThan(0);
      expect(engine.status().strategy.metrics![0]!.value).toBe("Connected");
    } finally {
      await engine.stop();
    }
    await expect(fetch(`http://127.0.0.1:${port}/`, { method: "POST", body: "x" })).rejects.toThrow();
  });

  it("webhook: a port already in use stops the bot with a clear reason", async () => {
    const holder = await startWebhook({ port: 0, secret: "x".repeat(12), onMessage: () => ({ status: "ignored" }), onStatus: () => undefined, onFatal: () => undefined, log: () => undefined });
    const { market } = await fakeMarket();
    const engine = new BotEngine({ app: signalApp, exchange: new PaperExchange(market, 10_000), market });
    await engine.start({ ...base, source: "webhook", webhookPort: holder.port, webhookSecret: "x".repeat(12) }, RISK);
    await engine.tick();
    expect(engine.running).toBe(false);
    expect(engine.status().stopReason).toMatch(/already in use/);
    await holder.stop();
  });

  it("telegram: long-polls getUpdates, reads channel posts and keeps the offset", async () => {
    const calls: string[] = [];
    let served = false;
    const fakeFetch = (async (url: string, init?: RequestInit) => {
      calls.push(url);
      const json = (b: unknown) => new Response(JSON.stringify(b), { headers: { "content-type": "application/json" } });
      if (url.includes("/getMe")) return json({ ok: true, result: { username: "my_signal_bot" } });
      if (!served) {
        served = true;
        return json({
          ok: true,
          result: [
            { update_id: 500, channel_post: { message_id: 9, date: 1_700_000_000, chat: { id: -1001, type: "channel", title: "VIP", username: "vipsignals" }, text: "#ETH LONG" } },
            { update_id: 501, message: { message_id: 3, date: 1_700_000_001, chat: { id: -2002, type: "group", title: "Chat" }, caption: "photo caption SHORT BTC" } },
            { update_id: 502, edited_channel_post: {} },
          ],
        });
      }
      // Hold the poll open until stopped, like Telegram does.
      return new Promise<Response>((_, reject) => init?.signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError"))));
    }) as unknown as typeof fetch;
    const got: IncomingMessage[] = [];
    let offset = 0;
    const states: string[] = [];
    const stop = await startTelegram({
      token: TOKEN,
      fetchImpl: fakeFetch,
      getOffset: () => offset,
      setOffset: (n) => (offset = n),
      onMessage: (m) => {
        got.push(m);
        return { status: "queued" };
      },
      onStatus: (s) => states.push(s),
      onFatal: () => undefined,
      log: () => undefined,
    });
    for (let i = 0; i < 50 && got.length < 2; i++) await new Promise((r) => setTimeout(r, 10));
    await stop();
    expect(got).toEqual([
      { id: "tg:-1001:9", time: 1_700_000_000_000, text: "#ETH LONG", chat: { id: "-1001", username: "vipsignals", title: "VIP" } },
      { id: "tg:-2002:3", time: 1_700_000_001_000, text: "photo caption SHORT BTC", chat: { id: "-2002", username: undefined, title: "Chat" } },
    ]);
    expect(offset).toBe(503);
    expect(calls[1]).toContain("offset=0&timeout=25");
    expect(calls[2]).toContain("offset=503");
    expect(states).toContain("connected");
    expect(states.at(-1)).toBe("off");
  });

  it("discord: loads discord.js and reports login problems in plain words (no network)", async () => {
    expect(discordError(new Error("Used disallowed intents"))).toMatch(/Message Content Intent/);
    expect(discordError(new Error("An invalid token was provided."))).toMatch(/did not accept the bot token/);
    let fatal = "";
    const stop = await startDiscord({ token: "", onMessage: () => ({ status: "queued" }), onStatus: () => undefined, onFatal: (r) => (fatal = r), log: () => undefined });
    await stop();
    expect(fatal).toMatch(/did not accept the bot token/);
  });

  it("telegram: a rejected token stops the bot", async () => {
    const fakeFetch = (async () => new Response(JSON.stringify({ ok: false, error_code: 401, description: "Unauthorized" }))) as unknown as typeof fetch;
    let fatal = "";
    const stop = await startTelegram({ token: TOKEN, fetchImpl: fakeFetch, getOffset: () => 0, setOffset: () => undefined, onMessage: () => ({ status: "queued" }), onStatus: () => undefined, onFatal: (r) => (fatal = r), log: () => undefined });
    for (let i = 0; i < 50 && !fatal; i++) await new Promise((r) => setTimeout(r, 10));
    await stop();
    expect(fatal).toMatch(/did not accept the bot token/);
  });
});
