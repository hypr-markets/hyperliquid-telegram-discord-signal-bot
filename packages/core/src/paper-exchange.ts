import { BUILDER_FEE_RATE } from "./builder.ts";
import { MarketData, MIN_ORDER_USD, roundPrice, roundSize } from "./market.ts";
import type { AccountSnapshot, Exchange, Fill, FundingPayment, OpenOrder, OrderIntent, OrderResult, Position } from "./types.ts";

/**
 * Practice mode: real Hyperliquid prices, simulated orders and money. Nothing is signed or sent.
 *
 * Fill model (deliberately simple, and a little pessimistic):
 * - market orders fill at once at the mid plus 0.03% against you;
 * - a resting buy fills at its own price once the mid trades at or below it (sell: at or above);
 * - a limit that already crosses the mid fills at once at the mid as a taker (post-only ones are rejected);
 * - fees are Hyperliquid's base tier (perps 0.045% taker / 0.015% maker, spot 0.07% / 0.04%) plus the 0.05%
 *   builder fee, so practice results include every cost the live app pays;
 * - perp funding is charged or paid every hour from Hyperliquid's live rates.
 * It does not model queue position, partial fills, liquidation or the order book, so live results will differ.
 */

const FEES = { perp: { taker: 0.00045, maker: 0.00015 }, spot: { taker: 0.0007, maker: 0.0004 } };
const SLIP = 0.0003;

interface PaperPos {
  size: number;
  entryPx: number;
  leverage: number;
}

interface PaperOrder extends OpenOrder {
  tif: "Gtc" | "Alo";
}

export interface PaperState {
  cash: number;
  positions: Record<string, PaperPos>;
  spot: Record<string, number>;
  orders: PaperOrder[];
  fills: Fill[];
  nextOid: number;
  leverage: Record<string, number>;
  lastFundingHour: number;
  fundingPaid: number;
  funding?: FundingPayment[];
}

export class PaperExchange implements Exchange {
  readonly mode = "paper" as const;
  readonly user = "practice";
  private s: PaperState;
  private mids: Record<string, number> = {};

  constructor(
    readonly market: MarketData,
    startingUsd = 10_000,
    state?: PaperState,
    private readonly now: () => number = Date.now,
  ) {
    this.s = state ?? {
      cash: startingUsd,
      positions: {},
      spot: {},
      orders: [],
      fills: [],
      nextOid: 1,
      leverage: {},
      lastFundingHour: Math.floor(now() / 3_600_000),
      fundingPaid: 0,
    };
  }

  /** Serialisable state, saved by the app so practice runs survive a restart. */
  snapshot(): PaperState {
    return structuredClone(this.s);
  }

  /** Pulls prices, fills resting orders that the price has reached and settles funding. Call before reading state. */
  async sync(): Promise<void> {
    await this.market.load();
    this.mids = await this.market.mids();
    for (const o of [...this.s.orders]) {
      const mid = this.mids[o.coin];
      if (!mid) continue;
      if (o.trigger) {
        // Sell stop-loss / buy take-profit fire on the way down; sell take-profit / buy stop-loss on the way up.
        const down = (o.side === "sell") === (o.trigger.tpsl === "sl");
        if (down ? mid <= o.trigger.px : mid >= o.trigger.px) {
          this.s.orders = this.s.orders.filter((x) => x.oid !== o.oid);
          const px = o.side === "buy" ? mid * (1 + SLIP) : mid * (1 - SLIP);
          let size = o.size;
          if (o.reduceOnly) size = Math.min(size, Math.abs(this.s.positions[o.coin]?.size ?? 0));
          if (size > 0) this.execute(o.coin, o.side, size, px, "taker", o.oid, o.reduceOnly);
        }
        continue;
      }
      if ((o.side === "buy" && mid <= o.price) || (o.side === "sell" && mid >= o.price)) {
        this.s.orders = this.s.orders.filter((x) => x.oid !== o.oid);
        this.execute(o.coin, o.side, o.size, o.price, "maker", o.oid, o.reduceOnly);
      }
    }
    await this.settleFunding();
  }

  private async settleFunding(): Promise<void> {
    const hour = Math.floor(this.now() / 3_600_000);
    if (hour <= this.s.lastFundingHour) return;
    const open = Object.entries(this.s.positions).filter(([, p]) => p.size !== 0);
    const hours = hour - this.s.lastFundingHour;
    this.s.lastFundingHour = hour;
    if (!open.length) return;
    const rates = new Map((await this.market.funding()).map((f) => [f.coin, f]));
    for (const [coin, p] of open) {
      const f = rates.get(coin);
      if (!f) continue;
      // Longs pay positive funding, shorts receive it.
      const payment = -p.size * f.markPx * f.hourlyRate * Math.min(hours, 24);
      this.s.cash += payment;
      this.s.fundingPaid -= payment;
      (this.s.funding ??= []).push({ coin, time: this.now(), usdc: payment, rate: f.hourlyRate });
      if (this.s.funding.length > 5000) this.s.funding.splice(0, this.s.funding.length - 5000);
    }
  }

  private feeRate(coin: string, role: "maker" | "taker"): number {
    const kind = this.market.require(coin).kind;
    return FEES[kind][role] + BUILDER_FEE_RATE;
  }

  private execute(coin: string, side: "buy" | "sell", size: number, price: number, role: "maker" | "taker", oid: number, reduceOnly: boolean): Fill | string {
    const m = this.market.require(coin);
    const notional = size * price;
    const fee = notional * FEES[m.kind][role];
    // Hyperliquid charges the builder fee on spot sells, not spot buys (see the fee calculator on the site).
    const builderFee = m.kind === "spot" && side === "buy" ? 0 : notional * BUILDER_FEE_RATE;
    let closedPnl = 0;
    let dir: string;
    if (m.kind === "spot") {
      const held = this.s.spot[m.base] ?? 0;
      if (side === "buy") {
        if (this.s.cash < notional + fee + builderFee) return "Insufficient USDC balance";
        this.s.cash -= notional + fee + builderFee;
        this.s.spot[m.base] = Number((held + size).toFixed(m.szDecimals + 2));
      } else {
        if (held + 1e-12 < size) return `Insufficient ${m.base} balance`;
        this.s.spot[m.base] = Math.max(0, Number((held - size).toFixed(m.szDecimals + 2)));
        this.s.cash += notional - fee - builderFee;
      }
      dir = side === "buy" ? "Buy" : "Sell";
    } else {
      const pos = this.s.positions[coin] ?? { size: 0, entryPx: 0, leverage: this.s.leverage[coin] ?? 5 };
      const signed = side === "buy" ? size : -size;
      if (reduceOnly && (pos.size === 0 || Math.sign(signed) === Math.sign(pos.size))) return "Reduce only order would increase position";
      const reducing = pos.size !== 0 && Math.sign(signed) !== Math.sign(pos.size);
      const lot = 10 ** -m.szDecimals;
      let newSize = Math.round((pos.size + signed) / lot) * lot;
      newSize = Number(newSize.toFixed(m.szDecimals));
      if (reduceOnly && Math.sign(newSize) !== Math.sign(pos.size) && newSize !== 0) newSize = 0;
      const opening = reducing ? Math.max(0, Math.abs(signed) - Math.abs(pos.size)) : Math.abs(signed);
      if (opening > 0) {
        const lev = this.s.leverage[coin] ?? 5;
        const need = (opening * price) / lev + fee + builderFee;
        if (need > this.available()) return "Insufficient margin";
      }
      if (reducing) {
        const closed = Math.min(Math.abs(signed), Math.abs(pos.size));
        closedPnl = closed * (price - pos.entryPx) * Math.sign(pos.size);
        this.s.cash += closedPnl;
      }
      if (newSize === 0) {
        delete this.s.positions[coin];
      } else if (!reducing || Math.sign(newSize) !== Math.sign(pos.size)) {
        // Opening, adding, or flipping: new average entry for the open part.
        const entry = reducing ? price : (Math.abs(pos.size) * pos.entryPx + size * price) / (Math.abs(pos.size) + size);
        this.s.positions[coin] = { size: newSize, entryPx: entry, leverage: this.s.leverage[coin] ?? 5 };
      } else {
        this.s.positions[coin] = { ...pos, size: newSize };
      }
      this.s.cash -= fee + builderFee;
      dir = reducing ? (pos.size > 0 ? "Close Long" : "Close Short") : side === "buy" ? "Open Long" : "Open Short";
    }
    const fill: Fill = { coin, side, price, size, time: this.now(), oid, fee, builderFee, closedPnl, dir };
    this.s.fills.push(fill);
    if (this.s.fills.length > 5000) this.s.fills.splice(0, this.s.fills.length - 5000);
    return fill;
  }

  private positionsList(): Position[] {
    return Object.entries(this.s.positions).map(([coin, p]) => {
      const mid = this.mids[coin] ?? p.entryPx;
      return {
        coin,
        size: p.size,
        entryPx: p.entryPx,
        unrealizedPnl: p.size * (mid - p.entryPx),
        leverage: p.leverage,
        liquidationPx: null,
        marginUsed: (Math.abs(p.size) * mid) / p.leverage,
      };
    });
  }

  private equity(): number {
    const upnl = this.positionsList().reduce((s, p) => s + p.unrealizedPnl, 0);
    let spotValue = 0;
    for (const [token, amt] of Object.entries(this.s.spot)) {
      if (!amt) continue;
      const pair = this.market.spots().find((m) => m.base === token && m.label.endsWith("/USDC"));
      spotValue += amt * (pair ? (this.mids[pair.coin] ?? 0) : 0);
    }
    return this.s.cash + upnl + spotValue;
  }

  private available(): number {
    const used = this.positionsList().reduce((s, p) => s + p.marginUsed, 0);
    const upnl = this.positionsList().reduce((s, p) => s + p.unrealizedPnl, 0);
    return Math.max(0, this.s.cash + upnl - used);
  }

  async placeOrders(intents: OrderIntent[]): Promise<OrderResult[]> {
    await this.sync();
    return intents.map((intent): OrderResult => {
      const m = this.market.get(intent.coin);
      if (!m) return { status: "rejected", error: `Unknown market ${intent.coin}`, intent };
      const size = roundSize(intent.size, m.szDecimals);
      const mid = this.mids[intent.coin];
      if (!mid) return { status: "rejected", error: `No price for ${m.label}`, intent };
      if (size <= 0) return { status: "rejected", error: "Order size rounds to zero", intent };
      const refPx = intent.type === "limit" ? (intent.price ?? 0) : intent.type === "trigger" ? (intent.triggerPx ?? mid) : mid;
      if (!intent.reduceOnly && intent.type !== "trigger" && size * refPx < MIN_ORDER_USD) {
        return { status: "rejected", error: `Order is worth $${(size * refPx).toFixed(2)}; the minimum is $${MIN_ORDER_USD}`, intent };
      }
      const oid = this.s.nextOid++;
      if (intent.type === "trigger") {
        if (!intent.triggerPx || !intent.tpsl) return { status: "rejected", error: "Stop order needs a trigger price", intent };
        this.s.orders.push({
          coin: intent.coin,
          oid,
          side: intent.side,
          price: intent.triggerPx,
          size,
          reduceOnly: !!intent.reduceOnly,
          cloid: intent.cloid ?? null,
          timestamp: this.now(),
          tif: "Gtc",
          trigger: { px: roundPrice(intent.triggerPx, m.szDecimals, m.kind === "spot"), tpsl: intent.tpsl },
        });
        return { status: "resting", oid, intent };
      }
      if (intent.type === "market") {
        const px = intent.side === "buy" ? mid * (1 + SLIP) : mid * (1 - SLIP);
        const r = this.execute(intent.coin, intent.side, size, px, "taker", oid, !!intent.reduceOnly);
        return typeof r === "string" ? { status: "rejected", error: r, intent } : { status: "filled", oid, avgPx: px, filledSize: size, intent };
      }
      const price = roundPrice(intent.price!, m.szDecimals, m.kind === "spot");
      const crosses = intent.side === "buy" ? price >= mid : price <= mid;
      if (crosses) {
        if (intent.tif === "Alo") return { status: "rejected", error: "Post only order would have immediately matched", intent };
        const r = this.execute(intent.coin, intent.side, size, mid, "taker", oid, !!intent.reduceOnly);
        return typeof r === "string" ? { status: "rejected", error: r, intent } : { status: "filled", oid, avgPx: mid, filledSize: size, intent };
      }
      if (intent.tif === "Ioc") return { status: "rejected", error: "Immediate or cancel order could not match", intent };
      if (m.kind === "spot" && intent.side === "sell" && (this.s.spot[m.base] ?? 0) + 1e-12 < size) {
        return { status: "rejected", error: `Insufficient ${m.base} balance`, intent };
      }
      this.s.orders.push({
        coin: intent.coin,
        oid,
        side: intent.side,
        price,
        size,
        reduceOnly: !!intent.reduceOnly,
        cloid: intent.cloid ?? null,
        timestamp: this.now(),
        tif: intent.tif === "Alo" ? "Alo" : "Gtc",
      });
      return { status: "resting", oid, intent };
    });
  }

  async cancelOrders(orders: { coin: string; oid: number }[]): Promise<void> {
    const ids = new Set(orders.map((o) => o.oid));
    this.s.orders = this.s.orders.filter((o) => !ids.has(o.oid));
  }

  async cancelAll(coin?: string): Promise<void> {
    this.s.orders = this.s.orders.filter((o) => coin && o.coin !== coin);
  }

  async openOrders(): Promise<OpenOrder[]> {
    await this.sync();
    return this.s.orders.map(({ tif: _tif, ...o }) => o);
  }

  async account(): Promise<AccountSnapshot> {
    await this.sync();
    const spot = [{ token: "USDC", total: this.s.cash, hold: 0 }];
    for (const [token, total] of Object.entries(this.s.spot)) if (total > 1e-12) spot.push({ token, total, hold: 0 });
    const positions = this.positionsList();
    return {
      equity: this.equity(),
      available: this.available(),
      unrealizedPnl: positions.reduce((s, p) => s + p.unrealizedPnl, 0),
      positions,
      spot,
      unified: true,
    };
  }

  async fills(since: number): Promise<Fill[]> {
    return this.s.fills.filter((f) => f.time >= since);
  }

  async fundingHistory(since: number): Promise<FundingPayment[]> {
    return (this.s.funding ?? []).filter((f) => f.time >= since);
  }

  async setLeverage(coin: string, leverage: number): Promise<void> {
    const m = this.market.get(coin);
    this.s.leverage[coin] = Math.max(1, Math.min(Math.round(leverage), m?.maxLeverage ?? 50));
  }

  /** Funding paid (positive) or received (negative) so far in practice mode. */
  get fundingPaid(): number {
    return this.s.fundingPaid;
  }
}
