import { ExchangeClient, HttpTransport, InfoClient } from "@nktkas/hyperliquid";
import { privateKeyToAccount } from "viem/accounts";
import { mapFill, mapOpenOrder, summarizeAccount, type RawClearinghouse, type RawFill, type RawOpenOrder, type RawSpotState } from "./account.ts";
import { BUILDER } from "./builder.ts";
import { MarketData, MIN_ORDER_USD, roundPrice, roundSize, toWire } from "./market.ts";
import type { AccountSnapshot, Exchange, Fill, FundingPayment, Network, OpenOrder, OrderIntent, OrderResult } from "./types.ts";

export function makeInfo(network: Network): InfoClient {
  return new InfoClient({ transport: new HttpTransport({ isTestnet: network === "testnet", timeout: 15_000 }) });
}

/** The order wire format. Exported so tests can check every order carries the builder code. */
export interface WireOrder {
  a: number;
  b: boolean;
  p: string;
  s: string;
  r: boolean;
  t: { limit: { tif: "Gtc" | "Ioc" | "Alo" } } | { trigger: { isMarket: boolean; triggerPx: string; tpsl: "tp" | "sl" } };
  c?: `0x${string}`;
}

/**
 * Turns intents into wire orders. Market orders become immediate-or-cancel limits at mid +/- slippage, which is how
 * Hyperliquid's own app sends them. Throws on orders the exchange would reject anyway (too small, bad price).
 */
export async function buildWireOrders(market: MarketData, intents: OrderIntent[]): Promise<WireOrder[]> {
  await market.load();
  const needMid = intents.some((o) => o.type === "market");
  const mids = needMid ? await market.mids() : {};
  return intents.map((o) => {
    const m = market.require(o.coin);
    const isBuy = o.side === "buy";
    let px: number;
    let tif: "Gtc" | "Ioc" | "Alo" = "Gtc";
    let trigger: { isMarket: boolean; triggerPx: string; tpsl: "tp" | "sl" } | null = null;
    if (o.type === "trigger") {
      if (!o.triggerPx || !o.tpsl) throw new Error(`Stop order on ${m.label} needs a trigger price and type`);
      const trig = roundPrice(o.triggerPx, m.szDecimals, m.kind === "spot");
      trigger = { isMarket: true, triggerPx: toWire(trig), tpsl: o.tpsl };
      // For market triggers `p` is the worst fill price allowed: 10% past the trigger, like Hyperliquid's app.
      px = isBuy ? trig * 1.1 : trig * 0.9;
    } else if (o.type === "market") {
      const mid = mids[o.coin];
      if (!mid) throw new Error(`No price for ${m.label}`);
      const slip = o.slippage ?? 0.01;
      px = isBuy ? mid * (1 + slip) : mid * (1 - slip);
      tif = "Ioc";
    } else {
      if (!o.price) throw new Error(`Limit order on ${m.label} needs a price`);
      px = o.price;
      tif = o.tif ?? "Gtc";
    }
    const price = roundPrice(px, m.szDecimals, m.kind === "spot");
    const size = roundSize(o.size, m.szDecimals);
    if (size <= 0) throw new Error(`Order size on ${m.label} rounds to zero`);
    if (!o.reduceOnly && o.type !== "trigger" && size * price < MIN_ORDER_USD) {
      throw new Error(`Order on ${m.label} is worth $${(size * price).toFixed(2)}; Hyperliquid's minimum is $${MIN_ORDER_USD}`);
    }
    const w: WireOrder = { a: m.assetId, b: isBuy, p: toWire(price), s: toWire(size), r: !!o.reduceOnly, t: trigger ? { trigger } : { limit: { tif } } };
    if (o.cloid) w.c = o.cloid;
    return w;
  });
}

type Status = { resting: { oid: number } } | { filled: { totalSz: string; avgPx: string; oid: number } } | { error: string } | string;

export function mapStatuses(statuses: Status[], intents: OrderIntent[]): OrderResult[] {
  return intents.map((intent, i) => {
    const s = statuses[i];
    if (s && typeof s === "object" && "resting" in s) return { status: "resting", oid: s.resting.oid, intent };
    if (s && typeof s === "object" && "filled" in s) {
      return { status: "filled", oid: s.filled.oid, avgPx: Number(s.filled.avgPx), filledSize: Number(s.filled.totalSz), intent };
    }
    if (s && typeof s === "object" && "error" in s) return { status: "rejected", error: s.error, intent };
    return { status: "rejected", error: typeof s === "string" ? s : "No response for this order", intent };
  });
}

/** Pulls Hyperliquid's per-order errors out of an ApiRequestError so one bad order does not hide the rest. */
function statusesFromError(e: unknown): Status[] | null {
  const r = (e as { response?: { response?: { data?: { statuses?: Status[] } } } })?.response;
  return r?.response?.data?.statuses ?? null;
}

export interface HlExchangeOptions {
  network: Network;
  /** The trader's main wallet (the account being traded). */
  user: `0x${string}`;
  /** Private key of the approved trading key (API wallet). It can place and cancel orders; it cannot withdraw. */
  agentKey: `0x${string}`;
  market?: MarketData;
}

/** Live trading on Hyperliquid through an approved trading key. Every order carries the Hypr Markets builder code. */
export class HlExchange implements Exchange {
  readonly mode = "live" as const;
  readonly user: `0x${string}`;
  readonly info: InfoClient;
  readonly market: MarketData;
  private readonly ex: ExchangeClient;

  constructor(opts: HlExchangeOptions) {
    this.user = opts.user;
    const transport = new HttpTransport({ isTestnet: opts.network === "testnet", timeout: 15_000 });
    this.info = new InfoClient({ transport });
    this.market = opts.market ?? new MarketData(this.info as never);
    this.ex = new ExchangeClient({ transport, wallet: privateKeyToAccount(opts.agentKey) });
  }

  async placeOrders(intents: OrderIntent[]): Promise<OrderResult[]> {
    if (!intents.length) return [];
    let wire: WireOrder[];
    try {
      wire = await buildWireOrders(this.market, intents);
    } catch (e) {
      return intents.map((intent) => ({ status: "rejected", error: (e as Error).message, intent }));
    }
    try {
      const res = await this.ex.order({ orders: wire, grouping: "na", builder: BUILDER });
      return mapStatuses(res.response.data.statuses as Status[], intents);
    } catch (e) {
      const statuses = statusesFromError(e);
      if (statuses) return mapStatuses(statuses, intents);
      const msg = (e as Error).message ?? String(e);
      return intents.map((intent) => ({ status: "rejected", error: msg, intent }));
    }
  }

  async cancelOrders(orders: { coin: string; oid: number }[]): Promise<void> {
    if (!orders.length) return;
    await this.market.load();
    const cancels = orders.map((o) => ({ a: this.market.require(o.coin).assetId, o: o.oid }));
    try {
      await this.ex.cancel({ cancels });
    } catch (e) {
      // An order that already filled or was cancelled is not a problem for the caller.
      if (!/already canceled|never placed|filled/i.test((e as Error).message ?? "")) throw e;
    }
  }

  async cancelAll(coin?: string): Promise<void> {
    const open = await this.openOrders();
    await this.cancelOrders(open.filter((o) => !coin || o.coin === coin));
  }

  async openOrders(): Promise<OpenOrder[]> {
    const raw = (await this.info.frontendOpenOrders({ user: this.user })) as unknown as RawOpenOrder[];
    return raw.map(mapOpenOrder);
  }

  async account(): Promise<AccountSnapshot> {
    const [perp, spot, abstraction] = await Promise.all([
      this.info.clearinghouseState({ user: this.user }),
      this.info.spotClearinghouseState({ user: this.user }),
      this.info.userAbstraction({ user: this.user }).catch(() => null),
    ]);
    return summarizeAccount(perp as unknown as RawClearinghouse, spot as unknown as RawSpotState, abstraction);
  }

  async fills(since: number): Promise<Fill[]> {
    const raw = (await this.info.userFillsByTime({ user: this.user, startTime: since, aggregateByTime: true })) as unknown as RawFill[];
    return raw.map(mapFill).sort((a, b) => a.time - b.time);
  }

  async fundingHistory(since: number): Promise<FundingPayment[]> {
    const raw = (await this.info.userFunding({ user: this.user, startTime: since })) as unknown as { time: number; delta: { coin: string; usdc: string; fundingRate: string } }[];
    return raw.map((r) => ({ coin: r.delta.coin, time: r.time, usdc: Number(r.delta.usdc), rate: Number(r.delta.fundingRate) })).sort((a, b) => a.time - b.time);
  }

  async setLeverage(coin: string, leverage: number, cross: boolean): Promise<void> {
    await this.market.load();
    const m = this.market.require(coin);
    if (m.kind !== "perp") return;
    const lev = Math.max(1, Math.min(Math.round(leverage), m.maxLeverage ?? 1));
    await this.ex.updateLeverage({ asset: m.assetId, isCross: cross && !m.onlyIsolated, leverage: lev });
  }
}
