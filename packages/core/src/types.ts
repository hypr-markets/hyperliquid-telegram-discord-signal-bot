/** Shared shapes used by the exchange adapters, the engine and every strategy. */

export type Network = "mainnet" | "testnet";
export type Side = "buy" | "sell";

/** A market as the apps name it. Perps use the coin ("BTC"); spot uses Hyperliquid's coin key ("@142", "PURR/USDC"). */
export interface MarketInfo {
  /** Hyperliquid's coin key used in orders, fills and positions: "BTC" or "@142". */
  coin: string;
  /** Friendly label: "BTC-PERP" or "UBTC/USDC". */
  label: string;
  /** Base asset name as Hyperliquid lists it: "BTC" for perps, "UBTC" for spot. */
  base: string;
  kind: "perp" | "spot";
  /** Asset id used in order actions (perp index, or 10000 + spot pair index). */
  assetId: number;
  szDecimals: number;
  /** Perps only. */
  maxLeverage?: number;
  /** Perps only: true when the market only allows isolated margin. */
  onlyIsolated?: boolean;
}

export interface OrderIntent {
  coin: string;
  side: Side;
  /** Size in coins. Rounded down to the market's size decimals before sending. */
  size: number;
  /**
   * "limit" rests at `price`; "market" is an immediate-or-cancel limit at the mid +/- `slippage`; "trigger" is a
   * stop-loss or take-profit kept on Hyperliquid's side (it works while the app is closed) that sends a market order
   * when the price reaches `triggerPx`.
   */
  type: "limit" | "market" | "trigger";
  price?: number;
  /** Trigger orders only. */
  triggerPx?: number;
  /** Trigger orders only: "sl" fires when the price moves against the position, "tp" when it moves in favour. */
  tpsl?: "tp" | "sl";
  /** Market orders only; defaults to 0.01 (1%). */
  slippage?: number;
  /** Limit orders only. Alo = post only. */
  tif?: "Gtc" | "Ioc" | "Alo";
  reduceOnly?: boolean;
  /** Client order id (0x + 32 hex). Optional. */
  cloid?: `0x${string}`;
  /** Free text for the activity log ("grid level 4"). Never sent to the exchange. */
  tag?: string;
}

export type OrderResult =
  | { status: "resting"; oid: number; intent: OrderIntent }
  | { status: "filled"; oid: number; avgPx: number; filledSize: number; intent: OrderIntent }
  | { status: "rejected"; error: string; intent: OrderIntent };

export interface OpenOrder {
  coin: string;
  oid: number;
  side: Side;
  price: number;
  size: number;
  reduceOnly: boolean;
  cloid?: string | null;
  timestamp: number;
  /** Set for stop-loss / take-profit orders waiting for their trigger price. */
  trigger?: { px: number; tpsl: "tp" | "sl" };
}

export interface Position {
  coin: string;
  /** Signed size: positive long, negative short. */
  size: number;
  entryPx: number;
  unrealizedPnl: number;
  leverage: number;
  liquidationPx: number | null;
  marginUsed: number;
}

export interface SpotBalance {
  /** Token name ("USDC", "UBTC"). */
  token: string;
  total: number;
  hold: number;
}

export interface Fill {
  coin: string;
  side: Side;
  price: number;
  size: number;
  time: number;
  oid: number;
  /** Exchange fee in quote currency (USDC for perps). */
  fee: number;
  builderFee: number;
  closedPnl: number;
  /** Hyperliquid's direction text ("Open Long", "Close Short", "Buy"). */
  dir: string;
  hash?: string;
}

export interface FundingPayment {
  coin: string;
  time: number;
  /** USDC received (positive) or paid (negative). */
  usdc: number;
  /** Hourly rate applied. */
  rate: number;
}

export interface AccountSnapshot {
  /** Total value in USDC: perp equity plus spot USDC (or the unified balance). */
  equity: number;
  /** Margin free to open new positions. */
  available: number;
  unrealizedPnl: number;
  positions: Position[];
  spot: SpotBalance[];
  /** True when the account uses Hyperliquid's unified (one balance) mode. */
  unified: boolean;
}

export interface FundingInfo {
  coin: string;
  /** Hourly funding rate as a fraction (0.0000125 = 0.00125%/h). */
  hourlyRate: number;
  markPx: number;
  openInterest: number;
  dayVolume: number;
}

/** What strategies trade through. The live and practice adapters both implement it. */
export interface Exchange {
  readonly mode: "live" | "paper";
  /** The wallet whose account is traded. */
  readonly user: string;
  placeOrders(orders: OrderIntent[]): Promise<OrderResult[]>;
  cancelOrders(orders: { coin: string; oid: number }[]): Promise<void>;
  /** Cancels every open order, or only those on `coin`. */
  cancelAll(coin?: string): Promise<void>;
  openOrders(): Promise<OpenOrder[]>;
  account(): Promise<AccountSnapshot>;
  /** Fills at or after `since` (ms), oldest first. */
  fills(since: number): Promise<Fill[]>;
  setLeverage(coin: string, leverage: number, cross: boolean): Promise<void>;
  /** Funding received or paid on perp positions since `since` (ms), oldest first. */
  fundingHistory(since: number): Promise<FundingPayment[]>;
  /** Moves USDC between the perp and spot balances (practice mode, or the live one when the app can sign it). */
  transferUsd?(amount: number, toPerp: boolean): Promise<void>;
}
