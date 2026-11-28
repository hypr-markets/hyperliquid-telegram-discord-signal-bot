import type { MarketData } from "./market.ts";
import type { AccountSnapshot, Exchange, OrderIntent, OrderResult } from "./types.ts";

/** Safety limits every app has. They are checked in code before any order leaves the computer. */
export interface RiskLimits {
  /** Stop the bot when equity falls this many USDC below where it started. 0 = off. */
  maxLossUsd: number;
  /** Largest single order in USDC. 0 = off. */
  maxOrderUsd: number;
  /** Largest open position per market in USDC (perps and spot holdings). 0 = off. */
  maxPositionUsd: number;
  /** When the bot stops (by you or by a limit): also close its positions at market. */
  closeOnStop: boolean;
}

export const DEFAULT_RISK: RiskLimits = { maxLossUsd: 0, maxOrderUsd: 0, maxPositionUsd: 0, closeOnStop: false };

export function lossLimitHit(limits: RiskLimits, startEquity: number, equity: number): boolean {
  return limits.maxLossUsd > 0 && startEquity - equity >= limits.maxLossUsd;
}

/**
 * Wraps an exchange so every order is checked against the safety limits first, and nothing is sent once the bot
 * is stopped. Orders that break a limit come back as rejected with the reason; the rest go through.
 */
export class GuardedExchange implements Exchange {
  private enabled = true;
  private lastAccount: { at: number; snap: AccountSnapshot } | null = null;

  constructor(
    private readonly inner: Exchange,
    private readonly market: MarketData,
    private limits: RiskLimits,
  ) {}

  get mode() {
    return this.inner.mode;
  }
  get user() {
    return this.inner.user;
  }

  setLimits(l: RiskLimits) {
    this.limits = l;
  }
  /** After stop, any further order is refused (closing orders use the inner exchange directly). */
  setEnabled(on: boolean) {
    this.enabled = on;
  }

  private async positionNotional(coin: string, mids: Record<string, number>): Promise<number> {
    if (!this.lastAccount || Date.now() - this.lastAccount.at > 2000) {
      this.lastAccount = { at: Date.now(), snap: await this.inner.account() };
    }
    const m = this.market.require(coin);
    const px = mids[coin] ?? 0;
    if (m.kind === "perp") {
      const p = this.lastAccount.snap.positions.find((x) => x.coin === coin);
      return p ? p.size * px : 0;
    }
    const held = this.lastAccount.snap.spot.find((b) => b.token === m.base)?.total ?? 0;
    return held * px;
  }

  async placeOrders(orders: OrderIntent[]): Promise<OrderResult[]> {
    if (!this.enabled) return orders.map((intent) => ({ status: "rejected", error: "The bot is stopped", intent }));
    await this.market.load();
    const mids = await this.market.mids();
    const allowed: OrderIntent[] = [];
    const out: (OrderResult | null)[] = [];
    // Running per-coin exposure so a batch cannot step past the limit together.
    const pending = new Map<string, number>();
    for (const o of orders) {
      const px = o.type === "limit" && o.price ? o.price : o.type === "trigger" && o.triggerPx ? o.triggerPx : (mids[o.coin] ?? 0);
      const value = o.size * px;
      // Reduce-only orders (closing, stop-losses) are never blocked: they can only make the position smaller.
      if (this.limits.maxOrderUsd > 0 && !o.reduceOnly && value > this.limits.maxOrderUsd * 1.0001) {
        out.push({ status: "rejected", error: `Safety limit: order worth $${value.toFixed(0)} is above your $${this.limits.maxOrderUsd} order limit`, intent: o });
        continue;
      }
      if (this.limits.maxPositionUsd > 0 && !o.reduceOnly) {
        const base = pending.get(o.coin) ?? (await this.positionNotional(o.coin, mids));
        const next = base + (o.side === "buy" ? value : -value);
        const m = this.market.require(o.coin);
        // Spot holdings cannot go negative, so only buys can break the spot limit.
        const breaks = m.kind === "spot" ? o.side === "buy" && next > this.limits.maxPositionUsd : Math.abs(next) > this.limits.maxPositionUsd && Math.abs(next) > Math.abs(base);
        if (breaks) {
          out.push({ status: "rejected", error: `Safety limit: this would make your ${m.label} position about $${Math.abs(next).toFixed(0)}, above your $${this.limits.maxPositionUsd} limit`, intent: o });
          continue;
        }
        pending.set(o.coin, next);
      }
      allowed.push(o);
      out.push(null);
    }
    const sent = await this.inner.placeOrders(allowed);
    let i = 0;
    return out.map((r) => r ?? sent[i++]!);
  }

  cancelOrders(orders: { coin: string; oid: number }[]) {
    return this.inner.cancelOrders(orders);
  }
  cancelAll(coin?: string) {
    return this.inner.cancelAll(coin);
  }
  openOrders() {
    return this.inner.openOrders();
  }
  account() {
    return this.inner.account();
  }
  fills(since: number) {
    return this.inner.fills(since);
  }
  setLeverage(coin: string, leverage: number, cross: boolean) {
    return this.inner.setLeverage(coin, leverage, cross);
  }
  fundingHistory(since: number) {
    return this.inner.fundingHistory(since);
  }
}
