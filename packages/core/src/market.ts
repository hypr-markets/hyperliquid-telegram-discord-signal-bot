import { mapFill, summarizeAccount, type RawClearinghouse, type RawFill, type RawSpotState } from "./account.ts";
import type { AccountSnapshot, Fill, FundingInfo, MarketInfo } from "./types.ts";

/**
 * Market list, prices and Hyperliquid's price/size rules.
 *
 * Hyperliquid rules (docs: "Tick and lot size"):
 * - size is rounded to the asset's `szDecimals`;
 * - a price has at most 5 significant figures and at most (6 - szDecimals) decimals on perps, (8 - szDecimals) on
 *   spot; integer prices are always allowed;
 * - an order must be worth at least $10.
 */

export const MIN_ORDER_USD = 10;

/** Friendly names traders type for Hyperliquid's wrapped spot tokens. */
export const SPOT_ALIASES: Record<string, string> = {
  BTC: "UBTC",
  ETH: "UETH",
  SOL: "USOL",
  FART: "UFART",
  PUMP: "UPUMP",
  XPL: "UXPL",
  ENA: "UENA",
};

/** The info calls MarketData needs. `InfoClient` from @nktkas/hyperliquid satisfies it. */
export interface MarketInfoApi {
  meta(): Promise<{ universe: { name: string; szDecimals: number; maxLeverage: number; onlyIsolated?: boolean; isDelisted?: boolean }[] }>;
  spotMeta(): Promise<{
    tokens: { name: string; index: number; szDecimals: number }[];
    universe: { name: string; tokens: number[]; index: number }[];
  }>;
  allMids(): Promise<Record<string, string>>;
  metaAndAssetCtxs(): Promise<[{ universe: { name: string }[] }, { funding: string; markPx: string; openInterest: string; dayNtlVlm: string }[]]>;
  /** Optional: only the apps that read candles or other traders' accounts need these. */
  candleSnapshot?(p: { coin: string; interval: CandleInterval; startTime: number; endTime?: number }): Promise<{ t: number; T: number; o: string; h: string; l: string; c: string; v: string }[]>;
  clearinghouseState?(p: { user: `0x${string}` }): Promise<unknown>;
  spotClearinghouseState?(p: { user: `0x${string}` }): Promise<unknown>;
  userAbstraction?(p: { user: `0x${string}` }): Promise<unknown>;
  userFillsByTime?(p: { user: `0x${string}`; startTime: number; aggregateByTime?: boolean }): Promise<unknown>;
}

export type CandleInterval = "1m" | "3m" | "5m" | "15m" | "30m" | "1h" | "2h" | "4h" | "8h" | "12h" | "1d";

export interface Candle {
  /** Open time (ms). */
  t: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

export const INTERVAL_MS: Record<CandleInterval, number> = {
  "1m": 60_000,
  "3m": 180_000,
  "5m": 300_000,
  "15m": 900_000,
  "30m": 1_800_000,
  "1h": 3_600_000,
  "2h": 7_200_000,
  "4h": 14_400_000,
  "8h": 28_800_000,
  "12h": 43_200_000,
  "1d": 86_400_000,
};

export class MarketData {
  private byCoin = new Map<string, MarketInfo>();
  private loadedAt = 0;
  private midsCache: { at: number; mids: Record<string, string> } | null = null;

  /** `midsTtlMs`: how long mid prices are reused (tests pass 0). */
  constructor(
    private readonly info: MarketInfoApi,
    private readonly midsTtlMs = 1500,
  ) {}

  /** Loads (or refreshes after 10 minutes) the perp and spot market lists. */
  async load(force = false): Promise<void> {
    if (!force && this.byCoin.size && Date.now() - this.loadedAt < 600_000) return;
    const [perps, spot] = await Promise.all([this.info.meta(), this.info.spotMeta()]);
    const next = new Map<string, MarketInfo>();
    perps.universe.forEach((m, i) => {
      if (m.isDelisted) return;
      next.set(m.name, {
        coin: m.name,
        label: `${m.name}-PERP`,
        base: m.name,
        kind: "perp",
        assetId: i,
        szDecimals: m.szDecimals,
        maxLeverage: m.maxLeverage,
        onlyIsolated: m.onlyIsolated ?? false,
      });
    });
    const tokenByIndex = new Map(spot.tokens.map((t) => [t.index, t]));
    for (const pair of spot.universe) {
      const base = tokenByIndex.get(pair.tokens[0]!);
      const quote = tokenByIndex.get(pair.tokens[1]!);
      if (!base || !quote) continue;
      next.set(pair.name, {
        coin: pair.name,
        label: `${base.name}/${quote.name}`,
        base: base.name,
        kind: "spot",
        assetId: 10_000 + pair.index,
        szDecimals: base.szDecimals,
      });
    }
    this.byCoin = next;
    this.loadedAt = Date.now();
  }

  perps(): MarketInfo[] {
    return [...this.byCoin.values()].filter((m) => m.kind === "perp");
  }

  spots(): MarketInfo[] {
    return [...this.byCoin.values()].filter((m) => m.kind === "spot");
  }

  /** Looks a market up by coin key ("BTC", "@142"). */
  get(coin: string): MarketInfo | undefined {
    return this.byCoin.get(coin);
  }

  /** Same as get(), but throws a readable error. */
  require(coin: string): MarketInfo {
    const m = this.byCoin.get(coin);
    if (!m) throw new Error(`Unknown market "${coin}"`);
    return m;
  }

  /** The perp market for a coin name a trader typed ("btc", "BTC-PERP"). */
  perp(name: string): MarketInfo | undefined {
    const n = name.trim().toUpperCase().replace(/-PERP$/, "");
    return this.byCoin.get(n) ?? [...this.byCoin.values()].find((m) => m.kind === "perp" && m.base.toUpperCase() === n);
  }

  /** The USDC spot pair for a token a trader typed ("BTC" -> UBTC/USDC, "HYPE" -> HYPE/USDC). */
  spot(name: string): MarketInfo | undefined {
    const n = name.trim().toUpperCase().replace(/\/USDC$/, "");
    const token = SPOT_ALIASES[n] ?? n;
    return this.spots().find((m) => m.base.toUpperCase() === token && m.label.endsWith("/USDC"));
  }

  /** Mid prices by coin key, cached for 1.5 s so several strategies ticking together share one request. */
  async mids(): Promise<Record<string, number>> {
    if (!this.midsCache || Date.now() - this.midsCache.at >= this.midsTtlMs) {
      this.midsCache = { at: Date.now(), mids: await this.info.allMids() };
    }
    const out: Record<string, number> = {};
    for (const [k, v] of Object.entries(this.midsCache.mids)) out[k] = Number(v);
    return out;
  }

  async mid(coin: string): Promise<number> {
    const px = (await this.mids())[coin];
    if (!px || !Number.isFinite(px)) throw new Error(`No price for ${coin}`);
    return px;
  }

  /** Current hourly funding, mark price, open interest and volume for every perp. */
  async funding(): Promise<FundingInfo[]> {
    const [meta, ctxs] = await this.info.metaAndAssetCtxs();
    return meta.universe.map((m, i) => {
      const c = ctxs[i]!;
      return {
        coin: m.name,
        hourlyRate: Number(c.funding),
        markPx: Number(c.markPx),
        openInterest: Number(c.openInterest) * Number(c.markPx),
        dayVolume: Number(c.dayNtlVlm),
      };
    });
  }

  /** The last `count` candles (oldest first). The newest one is still forming. */
  async candles(coin: string, interval: CandleInterval, count: number): Promise<Candle[]> {
    if (!this.info.candleSnapshot) throw new Error("Candles are not available");
    const startTime = Date.now() - INTERVAL_MS[interval] * (count + 1);
    const raw = await this.info.candleSnapshot({ coin, interval, startTime });
    return raw
      .map((k) => ({ t: k.t, open: Number(k.o), high: Number(k.h), low: Number(k.l), close: Number(k.c), volume: Number(k.v) }))
      .sort((a, b) => a.t - b.t)
      .slice(-count);
  }

  /** Any wallet's public account (positions, balances). Used to follow other traders. */
  async traderAccount(address: `0x${string}`): Promise<AccountSnapshot> {
    const i = this.info;
    if (!i.clearinghouseState || !i.spotClearinghouseState) throw new Error("Account reads are not available");
    const [perp, spot, abstraction] = await Promise.all([
      i.clearinghouseState({ user: address }),
      i.spotClearinghouseState({ user: address }),
      i.userAbstraction ? i.userAbstraction({ user: address }).catch(() => null) : Promise.resolve(null),
    ]);
    return summarizeAccount(perp as RawClearinghouse, spot as RawSpotState, abstraction);
  }

  /** Any wallet's public fills since `since` (ms), oldest first. */
  async traderFills(address: `0x${string}`, since: number): Promise<Fill[]> {
    if (!this.info.userFillsByTime) throw new Error("Fill reads are not available");
    const raw = (await this.info.userFillsByTime({ user: address, startTime: since, aggregateByTime: true })) as RawFill[];
    return raw.map(mapFill).sort((a, b) => a.time - b.time);
  }

  roundSize(coin: string, size: number): number {
    return roundSize(size, this.require(coin).szDecimals);
  }

  roundPrice(coin: string, price: number): number {
    const m = this.require(coin);
    return roundPrice(price, m.szDecimals, m.kind === "spot");
  }
}

/** Rounds a size DOWN to `szDecimals` (never sends more than asked for). */
export function roundSize(size: number, szDecimals: number): number {
  const f = 10 ** szDecimals;
  return Math.floor(Math.abs(size) * f + 1e-9) / f;
}

/** Rounds a price to 5 significant figures and the market's maximum decimals. */
export function roundPrice(price: number, szDecimals: number, isSpot: boolean): number {
  if (!(price > 0) || !Number.isFinite(price)) throw new Error(`Invalid price ${price}`);
  const maxDecimals = Math.max(0, (isSpot ? 8 : 6) - szDecimals);
  if (Number.isInteger(price) && price >= 100_000) return price;
  const sig = Number(price.toPrecision(5));
  return Number(sig.toFixed(maxDecimals));
}

/** A number as the plain decimal string Hyperliquid expects (no exponent, no trailing zeros). */
export function toWire(n: number): string {
  if (!Number.isFinite(n)) throw new Error(`Invalid number ${n}`);
  let s = n.toFixed(10);
  s = s.replace(/\.?0+$/, "");
  return s === "-0" ? "0" : s;
}
