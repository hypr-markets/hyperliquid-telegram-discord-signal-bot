import type { MarketData } from "./market.ts";
import { DEFAULT_RISK, GuardedExchange, lossLimitHit, type RiskLimits } from "./risk.ts";
import type { AppDefinition, LogLevel, Strategy, StrategyContext, StrategyStatus } from "./strategy.ts";
import type { AccountSnapshot, Exchange, Fill, OrderIntent, OrderResult } from "./types.ts";

export interface LogEntry {
  time: number;
  level: LogLevel;
  message: string;
}

/** Everything the engine saves so a run survives the app closing. */
export interface EngineSnapshot<C> {
  running: boolean;
  config: C;
  risk: RiskLimits;
  startedAt: number;
  startEquity: number;
  strategyState: Record<string, unknown>;
  /** Order ids this bot placed (fills on other orders are not counted as the bot's). */
  oids: number[];
  /** Net spot amount bought by the bot per coin key, so "close on stop" only sells what the bot bought. */
  spotBought: Record<string, number>;
  /** Net perp position the bot's own fills built per coin, so "close on stop" leaves the trader's own part alone. */
  perpNet?: Record<string, number>;
  touched: string[];
  stopReason?: string;
}

export interface EngineStatus {
  running: boolean;
  mode: "live" | "paper";
  startedAt: number | null;
  startEquity: number | null;
  account: AccountSnapshot | null;
  openOrders: number;
  /** The bot's own fills since start. */
  trades: number;
  volume: number;
  fees: number;
  builderFees: number;
  realizedPnl: number;
  lastTickAt: number | null;
  lastError: string | null;
  stopReason: string | null;
  strategy: StrategyStatus;
}

export interface EngineOptions<C extends object> {
  app: AppDefinition<C>;
  exchange: Exchange;
  market: MarketData;
  /** Called after every tick and on start/stop with the state to save. */
  persist?(snap: EngineSnapshot<C>): void;
  onLog?(entry: LogEntry): void;
  onStatus?(status: EngineStatus): void;
  now?(): number;
}

const MAX_ERRORS = 12;

export class BotEngine<C extends object> {
  private readonly app: AppDefinition<C>;
  private readonly inner: Exchange;
  private readonly ex: GuardedExchange;
  private readonly market: MarketData;
  private readonly strategy: Strategy<C>;
  private snap: EngineSnapshot<C> | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private ticking = false;
  private errors = 0;
  private lastError: string | null = null;
  private lastTickAt: number | null = null;
  private account: AccountSnapshot | null = null;
  private openOrderCount = 0;
  private botFills: Fill[] = [];
  private unlisten: (() => Promise<void> | void) | null = null;
  private pendingStop: string | null = null;
  private readonly logs: LogEntry[] = [];
  private readonly now: () => number;

  constructor(private readonly opts: EngineOptions<C>) {
    this.app = opts.app;
    this.inner = opts.exchange;
    this.market = opts.market;
    this.now = opts.now ?? Date.now;
    this.ex = new GuardedExchange(this.trackingExchange(), opts.market, DEFAULT_RISK);
    this.strategy = opts.app.create();
  }

  /** Wraps the exchange so the engine learns which orders and markets belong to this bot. */
  private trackingExchange(): Exchange {
    const inner = this.inner;
    const self = this;
    return {
      get mode() {
        return inner.mode;
      },
      get user() {
        return inner.user;
      },
      async placeOrders(orders: OrderIntent[]): Promise<OrderResult[]> {
        const res = await inner.placeOrders(orders);
        self.recordResults(res);
        return res;
      },
      cancelOrders: (o) => inner.cancelOrders(o),
      cancelAll: (c) => inner.cancelAll(c),
      openOrders: () => inner.openOrders(),
      account: () => inner.account(),
      fills: (s) => inner.fills(s),
      setLeverage: (c, l, x) => inner.setLeverage(c, l, x),
      fundingHistory: (s) => inner.fundingHistory(s),
    };
  }

  private recordResults(res: OrderResult[]) {
    const s = this.snap;
    if (!s) return;
    for (const r of res) {
      const label = this.market.get(r.intent.coin)?.label ?? r.intent.coin;
      const where = r.intent.type === "limit" && r.intent.price ? ` @ ${r.intent.price}` : r.intent.type === "trigger" ? ` ${r.intent.tpsl === "tp" ? "take profit" : "stop loss"} at ${r.intent.triggerPx}` : " at market";
      const what = `${r.intent.side === "buy" ? "Buy" : "Sell"} ${r.intent.size} ${label}${where}${r.intent.tag ? ` (${r.intent.tag})` : ""}`;
      if (r.status === "rejected") {
        this.log(`${what}: rejected: ${r.error}`, "warn");
        continue;
      }
      s.oids.push(r.oid);
      if (!s.touched.includes(r.intent.coin)) s.touched.push(r.intent.coin);
      this.log(r.status === "filled" ? `${what}: filled ${r.filledSize} @ ${r.avgPx}` : `${what}: placed`, "trade");
    }
    if (s.oids.length > 20_000) s.oids.splice(0, s.oids.length - 20_000);
  }

  log(message: string, level: LogLevel = "info") {
    const entry = { time: this.now(), level, message };
    this.logs.push(entry);
    if (this.logs.length > 500) this.logs.shift();
    this.opts.onLog?.(entry);
  }

  recentLogs(): LogEntry[] {
    return [...this.logs];
  }

  private ctx(): StrategyContext {
    const s = this.snap!;
    return {
      ex: this.ex,
      market: this.market,
      log: (m, l) => this.log(m, l),
      state: s.strategyState,
      startedAt: s.startedAt,
      now: this.now,
      requestStop: (reason) => {
        this.pendingStop = reason;
      },
    };
  }

  private interval(config: C): number {
    const i = this.app.intervalMs;
    const ms = typeof i === "function" ? i(config) : (i ?? 5000);
    return Math.max(1000, ms);
  }

  get running(): boolean {
    return !!this.snap?.running;
  }

  snapshot(): EngineSnapshot<C> | null {
    return this.snap ? structuredClone(this.snap) : null;
  }

  /** Starts a new run. Throws with the reasons if the settings are not valid. */
  async start(config: C, risk: RiskLimits): Promise<void> {
    if (this.running) throw new Error("Already running");
    await this.market.load();
    const problems = await this.app.validate(config, this.market);
    if (problems.length) throw new Error(problems.join("\n"));
    const account = await this.inner.account();
    this.snap = {
      running: true,
      config,
      risk,
      startedAt: this.now(),
      startEquity: account.equity,
      strategyState: {},
      oids: [],
      spotBought: {},
      touched: [],
    };
    this.account = account;
    this.botFills = [];
    this.errors = 0;
    this.lastError = null;
    this.ex.setLimits(risk);
    this.ex.setEnabled(true);
    this.pendingStop = null;
    this.log(`Started (${this.inner.mode === "paper" ? "practice mode" : "live"}) with $${account.equity.toFixed(2)} equity`);
    try {
      await this.strategy.start?.(this.ctx(), config);
      await this.startListener();
    } catch (e) {
      // A failed start leaves nothing running: cancel what it may have placed and mark the run stopped.
      this.log(`Could not start: ${(e as Error).message}`, "error");
      await this.stop(`Could not start: ${(e as Error).message}`, { cancelOrders: true, closePositions: false }).catch(() => undefined);
      throw e;
    }
    this.persist();
    this.schedule(0);
  }

  /** Continues a saved run after the app restarts (does not call strategy.start again). */
  async resume(saved: EngineSnapshot<C>): Promise<void> {
    if (this.running) return;
    await this.market.load();
    this.snap = structuredClone(saved);
    this.snap.running = true;
    delete this.snap.stopReason;
    this.ex.setLimits(this.snap.risk);
    this.ex.setEnabled(true);
    this.log("Resumed after the app restarted");
    await this.startListener();
    this.schedule(0);
  }

  /** Loads a stopped run so its numbers still show after a restart. */
  restoreStopped(saved: EngineSnapshot<C>) {
    this.snap = { ...structuredClone(saved), running: false };
  }

  private async startListener() {
    if (!this.strategy.listen || !this.snap) return;
    try {
      this.unlisten = await this.strategy.listen(this.ctx(), this.snap.config);
    } catch (e) {
      this.log(`Could not start listening: ${(e as Error).message}`, "error");
      throw e;
    }
  }

  /** Changes the safety limits of a running bot. */
  updateRisk(risk: RiskLimits) {
    if (!this.snap) return;
    this.snap.risk = risk;
    this.ex.setLimits(risk);
    this.persist();
  }

  async stop(reason = "Stopped by you", opts?: { cancelOrders?: boolean; closePositions?: boolean }): Promise<void> {
    const s = this.snap;
    if (!s || !s.running) return;
    s.running = false;
    s.stopReason = reason;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    const cancel = opts?.cancelOrders ?? true;
    const close = opts?.closePositions ?? s.risk.closeOnStop;
    try {
      await this.unlisten?.();
    } catch {
      /* listener already gone */
    }
    this.unlisten = null;
    try {
      await this.strategy.stop?.(this.ctx(), s.config);
    } catch (e) {
      this.log(`Strategy stop step failed: ${(e as Error).message}`, "warn");
    }
    this.ex.setEnabled(false);
    if (cancel || close) {
      // Only the bot's own orders: orders the trader placed by hand on the same market stay.
      try {
        const mine = new Set(s.oids);
        // Kept when positions stay open: the bot's reduce-only stop-loss / take-profit orders keep protecting them.
        const open = (await this.inner.openOrders()).filter((o) => mine.has(o.oid) && (close || !(o.trigger && o.reduceOnly)));
        const kept = close ? 0 : (await this.inner.openOrders()).filter((o) => mine.has(o.oid) && o.trigger && o.reduceOnly).length;
        if (kept) this.log(`Kept ${kept} stop-loss / take-profit order${kept === 1 ? "" : "s"} protecting the open position`);
        if (open.length) await this.inner.cancelOrders(open.map((o) => ({ coin: o.coin, oid: o.oid })));
        this.log(open.length ? `Cancelled the bot's ${open.length} open order${open.length === 1 ? "" : "s"}` : "The bot had no open orders");
      } catch (e) {
        this.log(`Could not cancel the bot's orders: ${(e as Error).message}`, "error");
      }
    }
    if (close) await this.closeTouched();
    this.log(`Stopped: ${reason}`, reason === "Stopped by you" ? "info" : "warn");
    this.persist();
    await this.refresh().catch(() => undefined);
    this.emitStatus();
  }

  /** Closes the perp positions the bot opened and sells the spot it bought, at market. */
  private async closeTouched() {
    const s = this.snap!;
    await this.refresh().catch(() => undefined);
    const account = await this.inner.account();
    const orders: OrderIntent[] = [];
    for (const coin of s.touched) {
      const m = this.market.get(coin);
      if (!m) continue;
      if (m.kind === "perp") {
        const p = account.positions.find((x) => x.coin === coin);
        const net = s.perpNet?.[coin] ?? p?.size ?? 0;
        // Close the bot's part only, and never more than the position (or in the wrong direction).
        if (p && p.size !== 0 && net !== 0 && Math.sign(net) === Math.sign(p.size)) {
          const size = Math.min(Math.abs(net), Math.abs(p.size));
          orders.push({ coin, side: p.size > 0 ? "sell" : "buy", size, type: "market", reduceOnly: true, slippage: 0.02, tag: "close on stop" });
        }
      } else {
        const held = account.spot.find((b) => b.token === m.base)?.total ?? 0;
        const amount = Math.min(held, s.spotBought[coin] ?? 0);
        if (amount > 0) orders.push({ coin, side: "sell", size: amount, type: "market", slippage: 0.02, tag: "close on stop" });
      }
    }
    if (!orders.length) return;
    const res = await this.inner.placeOrders(orders);
    for (const r of res) {
      if (r.status === "rejected") this.log(`Could not close ${r.intent.coin}: ${r.error}`, "error");
      else this.log(`Closed ${this.market.get(r.intent.coin)?.label ?? r.intent.coin}`, "trade");
    }
  }

  private schedule(delay: number) {
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => void this.tick(), delay);
  }

  /** One cycle: refresh the account, check the loss limit, run the strategy. Public for tests. */
  async tick(): Promise<void> {
    const s = this.snap;
    if (!s?.running || this.ticking) return;
    this.ticking = true;
    try {
      await this.refresh();
      if (this.account && lossLimitHit(s.risk, s.startEquity, this.account.equity)) {
        this.ticking = false;
        await this.stop(`Loss limit reached: equity fell $${(s.startEquity - this.account.equity).toFixed(2)} below the start`, { cancelOrders: true });
        return;
      }
      await this.strategy.tick(this.ctx(), s.config);
      this.errors = 0;
      this.lastError = null;
      if (this.pendingStop) {
        const reason = this.pendingStop;
        this.pendingStop = null;
        this.ticking = false;
        await this.stop(reason, { cancelOrders: true });
        return;
      }
    } catch (e) {
      this.errors++;
      this.lastError = (e as Error).message ?? String(e);
      this.log(this.lastError, "error");
      if (this.errors >= MAX_ERRORS) {
        this.ticking = false;
        await this.stop(`Stopped after ${MAX_ERRORS} errors in a row. Last error: ${this.lastError}`, { cancelOrders: true, closePositions: false });
        return;
      }
    } finally {
      this.ticking = false;
    }
    this.lastTickAt = this.now();
    this.persist();
    this.emitStatus();
    if (this.snap?.running) this.schedule(this.errors ? Math.min(60_000, this.interval(s.config) * 2 ** this.errors) : this.interval(s.config));
  }

  /** Reloads the account, open order count and the bot's own fills. */
  async refresh(): Promise<void> {
    const s = this.snap;
    const [account, orders] = await Promise.all([this.inner.account(), this.inner.openOrders()]);
    this.account = account;
    if (!s) {
      this.openOrderCount = orders.length;
      return;
    }
    const mine = new Set(s.oids);
    this.openOrderCount = orders.filter((o) => mine.has(o.oid)).length;
    const fills = await this.inner.fills(s.startedAt);
    this.botFills = fills.filter((f) => mine.has(f.oid));
    const bought: Record<string, number> = {};
    const perpNet: Record<string, number> = {};
    for (const f of this.botFills) {
      const target = this.market.get(f.coin)?.kind === "spot" ? bought : perpNet;
      target[f.coin] = (target[f.coin] ?? 0) + (f.side === "buy" ? f.size : -f.size);
    }
    s.spotBought = bought;
    s.perpNet = perpNet;
  }

  private persist() {
    if (this.snap) this.opts.persist?.(structuredClone(this.snap));
  }

  emitStatus() {
    this.opts.onStatus?.(this.status());
  }

  status(): EngineStatus {
    const s = this.snap;
    let strategy: StrategyStatus = {};
    if (s) {
      try {
        strategy = this.strategy.status(this.ctx(), s.config);
      } catch (e) {
        strategy = { notes: [`Status unavailable: ${(e as Error).message}`] };
      }
    }
    const f = this.botFills;
    return {
      running: !!s?.running,
      mode: this.inner.mode,
      startedAt: s?.startedAt ?? null,
      startEquity: s?.startEquity ?? null,
      account: this.account,
      openOrders: this.openOrderCount,
      trades: f.length,
      volume: f.reduce((a, x) => a + x.size * x.price, 0),
      fees: f.reduce((a, x) => a + x.fee, 0),
      builderFees: f.reduce((a, x) => a + x.builderFee, 0),
      realizedPnl: f.reduce((a, x) => a + x.closedPnl, 0),
      lastTickAt: this.lastTickAt,
      lastError: this.lastError,
      stopReason: s?.stopReason ?? null,
      strategy,
    };
  }
}
