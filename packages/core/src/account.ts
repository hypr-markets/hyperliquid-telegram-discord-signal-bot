import type { AccountSnapshot, Fill, OpenOrder, Position, Side, SpotBalance } from "./types.ts";

/** Raw Hyperliquid info responses, reduced to the fields used here. */
export interface RawClearinghouse {
  marginSummary: { accountValue: string; totalMarginUsed: string };
  withdrawable: string;
  assetPositions: {
    position: {
      coin: string;
      szi: string;
      entryPx: string;
      unrealizedPnl: string;
      leverage: { value: number };
      liquidationPx: string | null;
      marginUsed: string;
    };
  }[];
}

export interface RawSpotState {
  balances: { coin: string; total: string; hold: string }[];
  tokenToAvailableAfterMaintenance?: [number, string][];
}

const num = (v: string | number | null | undefined): number => {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
};

/** Hyperliquid account modes whose real balance lives in the spot clearinghouse. */
export const usesSpotCollateral = (abstraction: unknown): boolean =>
  abstraction === "unifiedAccount" || abstraction === "portfolioMargin";

/**
 * One view of the account, whichever mode it is in.
 *
 * Standard mode: perp equity is the perp account value; spot USDC is separate cash, so equity adds it.
 * Unified mode: spot USDC `total` already includes margin and the open positions' unrealized PnL, so it IS the
 * equity (adding the perp value again would count it twice).
 */
export function summarizeAccount(perp: RawClearinghouse, spot: RawSpotState, abstraction: unknown): AccountSnapshot {
  const positions: Position[] = perp.assetPositions
    .map(({ position: p }) => ({
      coin: p.coin,
      size: num(p.szi),
      entryPx: num(p.entryPx),
      unrealizedPnl: num(p.unrealizedPnl),
      leverage: num(p.leverage?.value),
      liquidationPx: p.liquidationPx == null ? null : num(p.liquidationPx),
      marginUsed: num(p.marginUsed),
    }))
    .filter((p) => p.size !== 0);
  const balances: SpotBalance[] = spot.balances
    .map((b) => ({ token: b.coin, total: num(b.total), hold: num(b.hold) }))
    .filter((b) => b.total !== 0);
  const unrealizedPnl = positions.reduce((s, p) => s + p.unrealizedPnl, 0);
  const usdc = balances.find((b) => b.token === "USDC");
  const unified = usesSpotCollateral(abstraction);
  if (unified) {
    const avail = spot.tokenToAvailableAfterMaintenance?.find(([token]) => token === 0)?.[1];
    return {
      equity: usdc?.total ?? 0,
      available: avail != null ? num(avail) : Math.max(0, (usdc?.total ?? 0) - (usdc?.hold ?? 0)),
      unrealizedPnl,
      positions,
      spot: balances,
      unified: true,
    };
  }
  const perpValue = num(perp.marginSummary.accountValue);
  return {
    equity: perpValue + (usdc?.total ?? 0),
    available: num(perp.withdrawable),
    unrealizedPnl,
    positions,
    spot: balances,
    unified: false,
  };
}

export interface RawOpenOrder {
  coin: string;
  oid: number;
  side: "B" | "A";
  limitPx: string;
  sz: string;
  reduceOnly?: boolean;
  cloid?: string | null;
  timestamp: number;
  isTrigger?: boolean;
  triggerPx?: string;
  orderType?: string;
}

export function mapOpenOrder(o: RawOpenOrder): OpenOrder {
  const trigger = o.isTrigger ? { px: num(o.triggerPx), tpsl: (/take profit/i.test(o.orderType ?? "") ? "tp" : "sl") as "tp" | "sl" } : undefined;
  return {
    ...(trigger ? { trigger } : {}),
    coin: o.coin,
    oid: o.oid,
    side: o.side === "B" ? "buy" : "sell",
    price: num(o.limitPx),
    size: num(o.sz),
    reduceOnly: !!o.reduceOnly,
    cloid: o.cloid ?? null,
    timestamp: o.timestamp,
  };
}

export interface RawFill {
  coin: string;
  px: string;
  sz: string;
  side: "B" | "A";
  time: number;
  oid: number;
  fee: string;
  builderFee?: string;
  closedPnl: string;
  dir: string;
  hash?: string;
}

export function mapFill(f: RawFill): Fill {
  const side: Side = f.side === "B" ? "buy" : "sell";
  return {
    coin: f.coin,
    side,
    price: num(f.px),
    size: num(f.sz),
    time: f.time,
    oid: f.oid,
    fee: num(f.fee),
    builderFee: num(f.builderFee),
    closedPnl: num(f.closedPnl),
    dir: f.dir,
    hash: f.hash,
  };
}
