import type { MarketData } from "./market.ts";
import type { RiskLimits } from "./risk.ts";
import type { Exchange } from "./types.ts";

/** A settings field. The desktop app draws the settings form from these, so strategies need no UI code. */
export type ConfigField =
  | (FieldBase & { type: "number"; min?: number; max?: number; step?: number; unit?: string })
  | (FieldBase & { type: "text"; placeholder?: string; multiline?: boolean })
  | (FieldBase & { type: "secret"; placeholder?: string })
  | (FieldBase & { type: "toggle" })
  | (FieldBase & { type: "select"; options: { value: string; label: string }[] })
  /** A market picker. `kind` limits it to perps or spot pairs; the value is the coin key ("BTC", "@142"). */
  | (FieldBase & { type: "market"; kind: "perp" | "spot" | "any" })
  | (FieldBase & { type: "address"; placeholder?: string })
  /** A list of { coin, weight } rows (basket allocations). Weights are percentages. */
  | (FieldBase & { type: "allocations"; kind: "perp" | "spot" });

interface FieldBase {
  key: string;
  label: string;
  help?: string;
  /** Fields with the same group are drawn together under that heading. */
  group?: string;
  /** Show only when another field has this value. */
  showIf?: { key: string; equals: unknown };
}

export interface Allocation {
  coin: string;
  weight: number;
}

export interface StatusMetric {
  label: string;
  value: string;
  tone?: "up" | "down" | "neutral" | "warn";
  hint?: string;
}

export interface StatusTable {
  title: string;
  columns: string[];
  rows: (string | number)[][];
  empty?: string;
}

/** What the dashboard shows for a strategy. Plain data, so one UI serves every app. */
export interface StrategyStatus {
  headline?: string;
  metrics?: StatusMetric[];
  tables?: StatusTable[];
  notes?: string[];
}

export type LogLevel = "info" | "trade" | "warn" | "error";

export interface StrategyContext {
  /** Orders go through the safety limits, then to Hyperliquid (with the builder code) or to practice mode. */
  ex: Exchange;
  market: MarketData;
  log(message: string, level?: LogLevel): void;
  /** Strategy memory. Saved after every tick and kept across restarts. Keep it JSON-safe. */
  state: Record<string, unknown>;
  /** When this run started (ms). */
  startedAt: number;
  now(): number;
  /** Ends the run after this tick (orders cancelled; positions closed only if the trader chose that). */
  requestStop(reason: string): void;
}

export interface Strategy<C> {
  /** Called once when the trader presses Start (not again on resume after a restart). */
  start?(ctx: StrategyContext, config: C): Promise<void>;
  /** Called every `intervalMs`. Throwing is fine: the engine logs it and tries again next tick. */
  tick(ctx: StrategyContext, config: C): Promise<void>;
  /** Called when the trader presses Stop, before the engine cancels orders (if asked to). */
  stop?(ctx: StrategyContext, config: C): Promise<void>;
  status(ctx: StrategyContext, config: C): StrategyStatus;
  /**
   * Long-running listeners (Telegram, Discord, websockets). Started after start(), stopped on stop(). Return a
   * function that stops it.
   */
  listen?(ctx: StrategyContext, config: C): Promise<() => Promise<void> | void>;
}

/** Everything one downloadable app needs: name, settings, defaults and the strategy itself. */
export interface AppDefinition<C extends object = Record<string, unknown>> {
  /** Repo and file id: "grid-bot". */
  id: string;
  /** Window title and product name: "Hypr Grid Bot". */
  name: string;
  /** Name of the trading key on Hyperliquid (keep it short): "Hypr Grid". */
  agentName: string;
  tagline: string;
  /** One paragraph shown on the welcome screen. */
  description: string;
  fields: ConfigField[];
  defaults: C;
  /** Returns problems with the settings, in plain words. Empty means OK to start. */
  validate(config: C, market: MarketData): string[] | Promise<string[]>;
  create(): Strategy<C>;
  /** Tick interval in ms (default 5000). */
  intervalMs?: number | ((config: C) => number);
  riskDefaults?: Partial<RiskLimits>;
  /** Shown in a box the trader must tick before the first start (martingale, leverage...). */
  warnings?: string[];
  /** How the app reads in its own words, for the welcome screen. Up to 4 short lines. */
  howItWorks?: string[];
}
