/** Types shared by the main process and the window. */
import type { ConfigField, EngineStatus, LogEntry, Network, RiskLimits } from "@hypr/core";

export type Mode = "paper" | "live";

export interface Settings<C = Record<string, unknown>> {
  mode: Mode;
  network: Network;
  config: C;
  risk: RiskLimits;
  /** Terms and risk warning accepted (version). */
  accepted: number;
  /** Strategy-specific warnings accepted. */
  warningsAccepted: boolean;
  /** Continue a running bot after the app restarts. */
  autoResume: boolean;
  /** Practice mode starting balance. */
  paperBalance: number;
}

export type Connection =
  | { state: "none" }
  | { state: "waiting"; agent: string; link: string }
  | { state: "needs-fee"; agent: string; link: string; user: string }
  | { state: "ready"; agent: string; user: string };

export interface MarketOption {
  coin: string;
  label: string;
  kind: "perp" | "spot";
}

export interface InitData {
  app: {
    id: string;
    name: string;
    tagline: string;
    description: string;
    fields: ConfigField[];
    warnings: string[];
    howItWorks: string[];
    repo: string;
  };
  version: string;
  platform: string;
  builder: { address: string; feePercent: string };
  siteUrl: string;
  settings: Settings;
  connection: Connection;
  markets: MarketOption[];
  status: EngineStatus | null;
  logs: LogEntry[];
}

export interface UpdateInfo {
  latest: string;
  url: string;
  newer: boolean;
}

/** The window's API (preload exposes it as window.hypr). */
export interface HyprApi {
  init(): Promise<InitData>;
  saveSettings(patch: Partial<Settings>): Promise<Settings>;
  connect(network: Network): Promise<Connection>;
  disconnect(): Promise<Connection>;
  start(): Promise<{ ok: true } | { ok: false; error: string }>;
  stop(close: boolean): Promise<void>;
  resetPractice(): Promise<void>;
  open(url: string): Promise<void>;
  checkUpdate(): Promise<UpdateInfo | null>;
  /** Runs the app's own settings check on a config (the saved one when omitted). Empty means ready to start. */
  validate(config?: Record<string, unknown>): Promise<string[]>;
  on(event: "status", cb: (s: EngineStatus) => void): () => void;
  on(event: "log", cb: (l: LogEntry) => void): () => void;
  on(event: "connection", cb: (c: Connection) => void): () => void;
  on(event: "settings", cb: (s: Settings) => void): () => void;
}

export const TERMS_VERSION = 1;

/** The family of free Hypr Markets desktop apps, for the "More free tools" menu and links back to each page. */
export interface ToolInfo {
  id: string;
  name: string;
  slug: string;
  blurb: string;
}

export const TOOLS: ToolInfo[] = [
  { id: "grid-bot", name: "Hypr Grid Bot", slug: "hyperliquid-grid-bot", blurb: "Buy low and sell high inside a price range" },
  { id: "copy-trader", name: "Hypr Copy Trader", slug: "hyperliquid-copy-trading-bot", blurb: "Mirror another wallet or vault at your size" },
  { id: "trading-bot", name: "Hypr Trading Bot", slug: "hyperliquid-trading-bot", blurb: "EMA cross, RSI, breakout or DCA rules" },
  { id: "martingale-bot", name: "Hypr Martingale Bot", slug: "hyperliquid-martingale-bot", blurb: "DCA cycles with safety orders" },
  { id: "basket-rebalancer", name: "Hypr Basket Rebalancer", slug: "hyperliquid-portfolio-rebalancer", blurb: "Hold a fixed mix of coins, rebalanced" },
  { id: "funding-arb", name: "Hypr Funding Arbitrage", slug: "hyperliquid-funding-rate-arbitrage-bot", blurb: "Collect funding with a spot + perp hedge" },
  { id: "signal-follower", name: "Hypr Signal Follower", slug: "hyperliquid-signal-bot", blurb: "Trade signals from Telegram, Discord or a webhook" },
];

export const SITE_HOME = "https://hypr.markets";
export const TOOLS_HUB = "https://app.hypr.markets/downloads";
export const toolUrl = (slug: string) => `https://app.hypr.markets/tools/${slug}`;
