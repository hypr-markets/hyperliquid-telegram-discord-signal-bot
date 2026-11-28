import { MIN_ORDER_USD, price as fmtPrice, stateOf, usd, type MarketData, type OrderIntent, type Strategy, type StrategyContext, type StrategyStatus } from "@hypr/core";
import { describeSignal, parseSignal, type Signal, type SignalSide } from "./parser.ts";
import { startSource, type IncomingMessage, type Outcome, type SourceStarter, type SourceState } from "./sources/index.ts";
import { telegramChatAllowed } from "./sources/telegram.ts";

export interface SignalConfig {
  source: "telegram-bot" | "discord-bot" | "webhook";
  telegramToken: string;
  /** Allowed Telegram chats: ids (-1001234567890) or @usernames, comma separated. Empty: none (the log names them). */
  telegramChats: string;
  discordToken: string;
  /** Allowed Discord channel ids, comma separated. Empty: none (the log names them). */
  discordChannels: string;
  webhookPort: number;
  webhookSecret: string;
  /** "fixed": `sizeUsd` USDC margin per signal; "equity": `sizePct` % of account value as margin. */
  sizeMode: "fixed" | "equity";
  sizeUsd: number;
  sizePct: number;
  /** Leverage when the signal names none, or when useSignalLeverage is off. */
  leverage: number;
  useSignalLeverage: boolean;
  /** Signal leverage above this is cut down to it. */
  maxLeverage: number;
  entryMode: "market" | "limit";
  /** Limit entries not filled after this many minutes are cancelled. */
  limitMinutes: number;
  /** Place the signal's stop loss and targets as reduce-only trigger orders on Hyperliquid. */
  useSignalSlTp: boolean;
  /** Stop loss % from the entry when the signal has none. 0 = none. */
  defaultSlPct: number;
  maxPositions: number;
  /** Messages older than this are ignored (seconds). 0 = no limit. */
  maxAgeSec: number;
  /** Only these coins (comma separated). Empty = any perp. */
  allowedCoins: string;
  /** A signal against an open signal position: close it and open the new side, or ignore the signal. */
  opposite: "reverse" | "ignore";
}

interface Row {
  id: string;
  time: number;
  text: string;
  parsed: string;
  result: string;
}

interface Tracked {
  coin: string;
  side: SignalSide;
  msgId: string;
  openedAt: number;
  /** "pending": a limit entry is waiting; "open": the position is on. */
  status: "pending" | "open";
  entryOid?: number;
  expiresAt?: number;
  lev: number;
  stopLoss?: number;
  takeProfits: number[];
  slOid?: number;
  tpOids: number[];
}

interface FollowState {
  /** Message ids already handled (duplicates are skipped). */
  seen: string[];
  /** The last 50 messages and what happened to them. */
  rows: Row[];
  received: number;
  executed: number;
  ignored: number;
  /** Local date of `today`. */
  day: string;
  today: number;
  /** Telegram getUpdates offset. */
  tgOffset: number;
  /** Signal positions (and waiting limit entries) by coin. */
  tracked: Record<string, Tracked>;
}

interface Queued {
  msgId: string;
  signal: Signal;
}

export function splitList(s: string | undefined): string[] {
  return (s ?? "")
    .split(/[\s,;]+/)
    .map((x) => x.trim())
    .filter(Boolean);
}

export function sourceName(c: Pick<SignalConfig, "source">): string {
  return c.source === "telegram-bot" ? "Telegram" : c.source === "discord-bot" ? "Discord" : "the webhook";
}

function dayKey(t: number): string {
  return new Date(t).toDateString();
}

function clock(t: number): string {
  const d = new Date(t);
  return [d.getHours(), d.getMinutes(), d.getSeconds()].map((n) => String(n).padStart(2, "0")).join(":");
}

function excerpt(text: string, max = 40): string {
  const one = text.replace(/\s+/g, " ").trim();
  return one.length > max ? `${one.slice(0, max - 1)}…` : one;
}

/**
 * Splits a position across take-profit prices: even pieces, the remainder on the last one. Drops the farthest
 * targets when a piece would be under one lot or Hyperliquid's $10 minimum. Returns [price, size] pairs.
 */
export function splitTargets(size: number, targets: number[], szDecimals: number): [number, number][] {
  if (!targets.length || !(size > 0)) return [];
  const f = 10 ** szDecimals;
  const units = Math.round(size * f);
  let k = targets.length;
  const tooSmall = (n: number) => {
    const per = Math.floor(units / n);
    return per === 0 || (per / f) * Math.min(...targets.slice(0, n)) < MIN_ORDER_USD;
  };
  while (k > 1 && tooSmall(k)) k--;
  const per = Math.floor(units / k);
  return targets.slice(0, k).map((px, i): [number, number] => [px, (i === k - 1 ? units - per * (k - 1) : per) / f]);
}

export async function validateSignals(c: SignalConfig, market: MarketData): Promise<string[]> {
  const p: string[] = [];
  if (c.source === "telegram-bot") {
    if (!/^\d{5,}:[A-Za-z0-9_-]{30,}$/.test(c.telegramToken ?? "")) p.push("Paste your Telegram bot token from @BotFather (it looks like 123456789:AAE...).");
  } else if (c.source === "discord-bot") {
    if (!/^[\w-]{20,}\.[\w-]{4,}\.[\w-]{20,}$/.test(c.discordToken ?? "")) p.push("Paste your Discord bot token (Developer Portal > your app > Bot > Reset Token).");
  } else if (c.source === "webhook") {
    if (!(Number.isInteger(c.webhookPort) && c.webhookPort >= 1024 && c.webhookPort <= 65535)) p.push("Use a webhook port between 1024 and 65535.");
    if ((c.webhookSecret ?? "").length < 12) p.push("Set a webhook secret of at least 12 characters. Senders must include it.");
  } else p.push("Choose where signals come from.");
  if (!(c.maxLeverage >= 1 && c.maxLeverage <= 50)) p.push("Highest leverage must be between 1 and 50.");
  if (!(c.leverage >= 1 && c.leverage <= c.maxLeverage)) p.push("Leverage must be between 1 and your highest leverage.");
  if (c.sizeMode === "fixed") {
    if (!(c.sizeUsd > 0)) p.push("Enter the USDC margin to use per signal.");
    else if (c.sizeUsd * c.leverage < MIN_ORDER_USD) p.push(`Margin × leverage is $${(c.sizeUsd * c.leverage).toFixed(2)}, under Hyperliquid's $${MIN_ORDER_USD} order minimum. Use more margin or leverage.`);
  } else if (!(c.sizePct > 0 && c.sizePct <= 100)) p.push("Use between 0.1% and 100% of your account per signal.");
  if (c.entryMode === "limit" && !(c.limitMinutes >= 1 && c.limitMinutes <= 7 * 24 * 60)) p.push("Cancel unfilled entries after between 1 minute and 7 days.");
  if (!(c.defaultSlPct >= 0 && c.defaultSlPct < 50)) p.push("The default stop loss must be between 0% (none) and 50%.");
  if (!(Number.isInteger(c.maxPositions) && c.maxPositions >= 1 && c.maxPositions <= 50)) p.push("Allow between 1 and 50 open signal positions.");
  if (!(c.maxAgeSec >= 0)) p.push("The message age limit cannot be negative.");
  for (const name of splitList(c.allowedCoins)) {
    if (!market.perp(name)) p.push(`${name} is not a Hyperliquid perp. Check the coin list.`);
  }
  return p;
}

type Result = { done: boolean; text: string };

export class SignalStrategy implements Strategy<SignalConfig> {
  /** Parsed signals waiting for the next tick. Memory only: after a restart old signals are not replayed. */
  private queue: Queued[] = [];
  private source: { state: SourceState; detail?: string } = { state: "off" };
  private warnedChats = new Set<string>();

  /** Tests pass a fake source starter. */
  constructor(private readonly startSourceFn: SourceStarter = startSource) {}

  private st(ctx: StrategyContext) {
    return stateOf<FollowState>(ctx, () => ({ seen: [], rows: [], received: 0, executed: 0, ignored: 0, day: "", today: 0, tgOffset: 0, tracked: {} }));
  }

  async start(ctx: StrategyContext, c: SignalConfig): Promise<void> {
    this.st(ctx);
    this.queue = [];
    ctx.log(`Following signals from ${sourceName(c)}. Margin per signal: ${c.sizeMode === "fixed" ? usd(c.sizeUsd) : `${c.sizePct}% of the account`}, at most ${c.maxPositions} open.`);
  }

  async listen(ctx: StrategyContext, c: SignalConfig): Promise<() => Promise<void> | void> {
    const fail = (reason: string) => {
      this.source = { state: "error", detail: reason };
      ctx.log(reason, "error");
      ctx.requestStop(reason);
    };
    try {
      return await this.startSourceFn(c, {
        onMessage: (m) => this.receive(ctx, c, m),
        onStatus: (state, detail) => {
          this.source = { state, detail };
        },
        onFatal: fail,
        log: (m, level) => ctx.log(m, level ?? "info"),
        getOffset: () => this.st(ctx).tgOffset,
        setOffset: (n) => {
          this.st(ctx).tgOffset = n;
        },
      });
    } catch (e) {
      fail((e as Error).message);
      return () => undefined;
    }
  }

  private chatAllowed(c: SignalConfig, m: IncomingMessage): boolean {
    if (c.source === "telegram-bot") return telegramChatAllowed(splitList(c.telegramChats), m.chat);
    if (c.source === "discord-bot") {
      const list = splitList(c.discordChannels);
      return list.includes(m.chat.id) || (m.chat.altId != null && list.includes(m.chat.altId));
    }
    return true;
  }

  /** Handles one incoming message: filter, dedupe, parse, and queue it for the next tick. */
  receive(ctx: StrategyContext, c: SignalConfig, m: IncomingMessage): Outcome {
    const s = this.st(ctx);
    if (s.seen.includes(m.id)) return { status: "duplicate", reason: "Already received" };
    if (!this.chatAllowed(c, m)) {
      if (!this.warnedChats.has(m.chat.id)) {
        this.warnedChats.add(m.chat.id);
        const add = c.source === "telegram-bot" ? (m.chat.username ? `@${m.chat.username} or ${m.chat.id}` : m.chat.id) : m.chat.id;
        ctx.log(`Ignoring messages from ${m.chat.title ?? m.chat.id} (id ${m.chat.id}). To follow it, add ${add} to the allowed ${c.source === "telegram-bot" ? "chats" : "channels"}.`, "warn");
      }
      return { status: "blocked", reason: "Not from an allowed chat" };
    }
    s.seen.push(m.id);
    if (s.seen.length > 500) s.seen.splice(0, s.seen.length - 500);
    s.received++;
    const row: Row = { id: m.id, time: m.time || ctx.now(), text: excerpt(m.text), parsed: "-", result: "" };
    s.rows.push(row);
    if (s.rows.length > 50) s.rows.splice(0, s.rows.length - 50);
    const ignore = (reason: string): Outcome => {
      row.result = `Ignored: ${reason}`;
      s.ignored++;
      return { status: "ignored", reason, parsed: row.parsed === "-" ? undefined : row.parsed };
    };

    const r = parseSignal(m.text, ctx.market.perps().map((x) => x.coin));
    if (!r.signal) return ignore(r.reason);
    const sig = r.signal;
    row.parsed = describeSignal(sig);
    const day = dayKey(ctx.now());
    if (s.day !== day) {
      s.day = day;
      s.today = 0;
    }
    s.today++;
    const age = ctx.now() - m.time;
    if (c.maxAgeSec > 0 && age > c.maxAgeSec * 1000) return ignore(`message is ${Math.round(age / 1000)}s old (your limit is ${c.maxAgeSec}s)`);
    const allowed = splitList(c.allowedCoins).map((x) => x.toUpperCase().replace(/-PERP$/, ""));
    if (sig.action === "open" && allowed.length && !allowed.includes(sig.coin!.toUpperCase())) return ignore(`${sig.coin} is not in your coin list`);
    this.queue.push({ msgId: m.id, signal: sig });
    row.result = "Waiting to trade";
    return { status: "queued", parsed: row.parsed };
  }

  async tick(ctx: StrategyContext, c: SignalConfig): Promise<void> {
    const s = this.st(ctx);
    await this.reconcile(ctx, c);
    while (this.queue.length) {
      const q = this.queue.shift()!;
      const row = s.rows.find((r) => r.id === q.msgId);
      let res: Result;
      try {
        res = await this.execute(ctx, c, q);
      } catch (e) {
        res = { done: false, text: `Failed: ${(e as Error).message}` };
      }
      if (res.done) s.executed++;
      else s.ignored++;
      if (row) row.result = res.text;
      ctx.log(`${describeSignal(q.signal)}: ${res.text}`, res.done ? "info" : "warn");
    }
  }

  private setRow(ctx: StrategyContext, msgId: string, text: string) {
    const row = this.st(ctx).rows.find((r) => r.id === msgId);
    if (row) row.result = text;
  }

  /** Follows up on waiting limit entries and notices positions that closed (stop loss, target, or by hand). */
  private async reconcile(ctx: StrategyContext, c: SignalConfig): Promise<void> {
    const s = this.st(ctx);
    const tracked = Object.values(s.tracked);
    if (!tracked.length) return;
    const [acct, open] = await Promise.all([ctx.ex.account(), ctx.ex.openOrders()]);
    const openIds = new Set(open.map((o) => o.oid));
    for (const t of tracked) {
      const label = ctx.market.get(t.coin)?.label ?? t.coin;
      const pos = acct.positions.find((p) => p.coin === t.coin && p.size !== 0);
      const posSide: SignalSide | null = pos ? (pos.size > 0 ? "long" : "short") : null;
      if (t.status === "pending") {
        const resting = t.entryOid != null && openIds.has(t.entryOid);
        if (resting && ctx.now() < (t.expiresAt ?? 0)) continue;
        if (resting) await ctx.ex.cancelOrders([{ coin: t.coin, oid: t.entryOid! }]);
        if (posSide === t.side) {
          t.status = "open";
          const prot = await this.protect(ctx, t, Math.abs(pos!.size));
          ctx.log(`${label} entry filled${resting ? " in part; the rest was cancelled" : ""}${prot}`, "trade");
          this.setRow(ctx, t.msgId, `Entry filled: ${t.side} ${Math.abs(pos!.size)} ${label}${prot}`);
        } else {
          delete s.tracked[t.coin];
          const why = resting ? `entry price not reached within ${c.limitMinutes} min; order cancelled` : "entry order is gone (cancelled outside the app)";
          ctx.log(`${label}: ${why}`, "warn");
          this.setRow(ctx, t.msgId, `Not filled: ${why}`);
        }
        continue;
      }
      if (posSide !== t.side) {
        const left = [t.slOid, ...t.tpOids].filter((o): o is number => o != null && openIds.has(o));
        if (left.length) await ctx.ex.cancelOrders(left.map((oid) => ({ coin: t.coin, oid })));
        delete s.tracked[t.coin];
        ctx.log(`${label} ${t.side} is closed (stop loss, target, or closed outside the app)`);
      }
    }
  }

  /** Cancels the app's orders on a coin and closes its signal position at market. */
  private async closeTracked(ctx: StrategyContext, coin: string): Promise<string> {
    const s = this.st(ctx);
    const t = s.tracked[coin];
    if (!t) return "";
    const label = ctx.market.get(coin)?.label ?? coin;
    const open = new Set((await ctx.ex.openOrders()).map((o) => o.oid));
    const mine = [t.entryOid, t.slOid, ...t.tpOids].filter((o): o is number => o != null && open.has(o));
    if (mine.length) await ctx.ex.cancelOrders(mine.map((oid) => ({ coin, oid })));
    const pos = (await ctx.ex.account()).positions.find((p) => p.coin === coin && p.size !== 0);
    let text: string;
    if (pos && (pos.size > 0 ? "long" : "short") === t.side) {
      const [r] = await ctx.ex.placeOrders([{ coin, side: pos.size > 0 ? "sell" : "buy", size: Math.abs(pos.size), type: "market", reduceOnly: true, slippage: 0.02, tag: "signal close" }]);
      if (!r || r.status === "rejected") throw new Error(`Could not close ${label}: ${r?.error ?? "no answer"}`);
      text = `Closed ${t.side} ${label}`;
    } else text = t.status === "pending" ? `Cancelled the waiting ${label} entry` : `${label} was already closed`;
    delete s.tracked[coin];
    return text;
  }

  private async execute(ctx: StrategyContext, c: SignalConfig, q: Queued): Promise<Result> {
    const s = this.st(ctx);
    const sig = q.signal;
    const ign = (why: string): Result => ({ done: false, text: `Ignored: ${why}` });

    if (sig.action === "closeAll") {
      const coins = Object.keys(s.tracked);
      if (!coins.length) return ign("no signal positions to close");
      const out: string[] = [];
      for (const coin of coins) out.push(await this.closeTracked(ctx, coin));
      return { done: true, text: out.join("; ") };
    }

    const coin = sig.coin!;
    const m = ctx.market.get(coin);
    if (!m || m.kind !== "perp") return ign(`${coin} is not a Hyperliquid perp`);
    const label = m.label;
    const t = s.tracked[coin];

    if (sig.action === "close") {
      if (!t) return ign(`no ${label} position from this app`);
      if (sig.side && sig.side !== t.side) return ign(`the app is ${t.side} ${label}; the signal closes a ${sig.side}`);
      return { done: true, text: await this.closeTracked(ctx, coin) };
    }

    // ---- Open ----
    const side = sig.side!;
    const long = side === "long";
    const acct = await ctx.ex.account();
    const pos = acct.positions.find((p) => p.coin === coin && p.size !== 0);
    let reverse = false;
    if (t || pos) {
      const cur: SignalSide = t ? t.side : pos!.size > 0 ? "long" : "short";
      if (!t) return ign(`you hold a ${cur} ${label} position the app did not open`);
      if (cur === side) return ign(t.status === "pending" ? `already waiting to enter ${cur} ${label}` : `already ${cur} ${label}`);
      if (c.opposite === "ignore") return ign(`signal against the open ${cur} ${label} position`);
      reverse = true;
    }
    const count = Object.keys(s.tracked).filter((k) => !(reverse && k === coin)).length;
    if (count >= c.maxPositions) return ign(`${count} signal position${count === 1 ? "" : "s"} already open (your limit is ${c.maxPositions})`);

    const want = c.useSignalLeverage && sig.leverage ? sig.leverage : c.leverage;
    const cap = Math.min(c.maxLeverage, m.maxLeverage ?? c.maxLeverage);
    const lev = Math.max(1, Math.floor(Math.min(want, cap)));
    const levNote = want > cap ? ` (signal asked ${want}x, capped)` : "";

    const mid = await ctx.market.mid(coin);
    const zone = sig.entry;
    const entryRef = zone == null ? null : Array.isArray(zone) ? (zone[0] + zone[1]) / 2 : zone;
    if (entryRef != null && Math.abs(entryRef - mid) / mid > 0.3) return ign(`the signal's entry ${fmtPrice(entryRef)} is far from the ${label} price ${fmtPrice(mid)}; check the coin`);
    const limitPx = c.entryMode === "limit" && zone != null ? (Array.isArray(zone) ? (long ? zone[1] : zone[0]) : zone) : null;
    const refPx = limitPx ?? mid;

    let sl = c.useSignalSlTp ? sig.stopLoss : undefined;
    if (sl == null && c.defaultSlPct > 0) sl = refPx * (long ? 1 - c.defaultSlPct / 100 : 1 + c.defaultSlPct / 100);
    if (sl != null && (long ? sl >= refPx : sl <= refPx)) return ign(`the price ${fmtPrice(refPx)} is already past the stop loss ${fmtPrice(sl)}`);
    const allTps = c.useSignalSlTp ? (sig.takeProfits ?? []) : [];
    const tps = allTps.filter((p) => (long ? p > refPx : p < refPx));
    if (allTps.length && !tps.length) return ign(`the price ${fmtPrice(refPx)} is already past every target`);

    const margin = c.sizeMode === "fixed" ? c.sizeUsd : (acct.equity * c.sizePct) / 100;
    const qty = ctx.market.roundSize(coin, (margin * lev) / refPx);
    if (qty * refPx < MIN_ORDER_USD) return ign(`the trade would be worth ${usd(qty * refPx)}, under Hyperliquid's $${MIN_ORDER_USD} minimum`);

    let note = "";
    if (reverse) note = `${await this.closeTracked(ctx, coin)}; `;
    await ctx.ex.setLeverage(coin, lev, !m.onlyIsolated);
    const orderSide = long ? "buy" : "sell";
    const intent: OrderIntent =
      limitPx != null
        ? { coin, side: orderSide, size: qty, type: "limit", price: ctx.market.roundPrice(coin, limitPx), tif: "Gtc", tag: "signal entry" }
        : { coin, side: orderSide, size: qty, type: "market", slippage: 0.01, tag: "signal entry" };
    const [r] = await ctx.ex.placeOrders([intent]);
    if (!r || r.status === "rejected") return { done: false, text: `${note}Order rejected: ${r?.error ?? "no answer"}` };
    const tr: Tracked = { coin, side, msgId: q.msgId, openedAt: ctx.now(), status: "open", entryOid: r.oid, lev, stopLoss: sl, takeProfits: tps, tpOids: [] };
    s.tracked[coin] = tr;
    if (r.status === "resting") {
      tr.status = "pending";
      tr.expiresAt = ctx.now() + c.limitMinutes * 60_000;
      return { done: true, text: `${note}Limit ${long ? "buy" : "sell"} ${qty} ${label} at ${fmtPrice(intent.price!)}, ${lev}x${levNote}; waiting up to ${c.limitMinutes} min` };
    }
    const held = (await ctx.ex.account()).positions.find((p) => p.coin === coin && p.size !== 0);
    const prot = await this.protect(ctx, tr, held ? Math.abs(held.size) : r.filledSize);
    return { done: true, text: `${note}${long ? "Bought" : "Sold"} ${r.filledSize} ${label} at ${fmtPrice(r.avgPx)}, ${lev}x${levNote}${prot}` };
  }

  /** Places the stop loss and the targets as reduce-only trigger orders. Returns a short note for the log. */
  private async protect(ctx: StrategyContext, t: Tracked, size: number): Promise<string> {
    const m = ctx.market.require(t.coin);
    const closeSide = t.side === "long" ? "sell" : "buy";
    const orders: OrderIntent[] = [];
    if (t.stopLoss != null) orders.push({ coin: t.coin, side: closeSide, size, type: "trigger", triggerPx: ctx.market.roundPrice(t.coin, t.stopLoss), tpsl: "sl", reduceOnly: true, tag: "signal stop loss" });
    const pieces = splitTargets(size, t.takeProfits, m.szDecimals);
    pieces.forEach(([px, sz], i) => orders.push({ coin: t.coin, side: closeSide, size: sz, type: "trigger", triggerPx: ctx.market.roundPrice(t.coin, px), tpsl: "tp", reduceOnly: true, tag: `signal target ${i + 1}` }));
    if (!orders.length) return "";
    const res = await ctx.ex.placeOrders(orders);
    const notes: string[] = [];
    res.forEach((r, i) => {
      const o = orders[i]!;
      if (r.status === "rejected") {
        if (o.tpsl === "sl") ctx.log(`The stop loss on ${m.label} was rejected (${r.error}). The position has no stop: set one yourself.`, "error");
        return;
      }
      if (o.tpsl === "sl") {
        t.slOid = r.oid;
        notes.push(`SL ${fmtPrice(o.triggerPx!)}`);
      } else t.tpOids.push(r.oid);
    });
    if (t.tpOids.length) notes.push(`${t.tpOids.length === 1 ? "target" : `${t.tpOids.length} targets`} ${pieces.slice(0, t.tpOids.length).map(([p]) => fmtPrice(p)).join(", ")}`);
    if (pieces.length < t.takeProfits.length) ctx.log(`${m.label}: the position is too small to split over ${t.takeProfits.length} targets; using the first ${pieces.length}.`, "warn");
    return notes.length ? ` · ${notes.join(" · ")}` : "";
  }

  status(ctx: StrategyContext, c: SignalConfig): StrategyStatus {
    const s = this.st(ctx);
    const src = sourceName(c);
    const today = s.day === dayKey(ctx.now()) ? s.today : 0;
    const st = this.source.state;
    const tracked = Object.values(s.tracked);
    const srcTitle = src.charAt(0).toUpperCase() + src.slice(1);
    return {
      headline:
        st === "error"
          ? `${srcTitle}: ${this.source.detail ?? "connection problem"}`
          : st === "off"
            ? `Follows signals from ${src} when you press Start.`
            : `Listening to ${src} · ${today} signal${today === 1 ? "" : "s"} today`,
      metrics: [
        {
          label: "Source",
          value: st === "connected" ? "Connected" : st === "connecting" ? "Connecting" : st === "error" ? "Error" : "Not listening",
          tone: st === "connected" ? "up" : st === "error" ? "down" : "neutral",
          hint: this.source.detail,
        },
        { label: "Messages received", value: String(s.received), hint: `${today} read as signals today` },
        { label: "Executed", value: String(s.executed), tone: s.executed ? "up" : "neutral" },
        { label: "Ignored", value: String(s.ignored), hint: "See the reason in the table" },
        { label: "Open signal positions", value: `${tracked.filter((t) => t.status === "open").length} / ${c.maxPositions}`, hint: tracked.some((t) => t.status === "pending") ? `${tracked.filter((t) => t.status === "pending").length} entry waiting` : undefined },
      ],
      tables: [
        {
          title: "Last messages",
          columns: ["Time", "Message", "Read as", "Result"],
          rows: [...s.rows].reverse().slice(0, 15).map((r) => [clock(r.time), r.text, r.parsed, r.result]),
          empty: c.source === "webhook" ? `Waiting for signals on http://127.0.0.1:${c.webhookPort}` : `Waiting for messages from ${src}.`,
        },
        {
          title: "Signal positions",
          columns: ["Coin", "Side", "Status", "Stop loss", "Targets"],
          rows: tracked.map((t) => [
            ctx.market.get(t.coin)?.label ?? t.coin,
            t.side === "long" ? "Long" : "Short",
            t.status === "pending" ? "Waiting for entry" : `Open, ${t.lev}x`,
            t.stopLoss != null ? fmtPrice(t.stopLoss) : "None",
            t.takeProfits.length ? t.takeProfits.map(fmtPrice).join(", ") : "None",
          ]),
          empty: "Positions the app opens show here.",
        },
      ],
      notes: [
        "Stop and targets are kept on Hyperliquid, so they work while this computer is off. Pressing Stop cancels the app's orders, including those stops: close the positions or set new stops yourself.",
        "Edited and deleted messages are not followed. Unclear messages are skipped, with the reason shown above.",
      ],
    };
  }
}
