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
  on(event: "status", cb: (s: EngineStatus) => void): () => void;
  on(event: "log", cb: (l: LogEntry) => void): () => void;
  on(event: "connection", cb: (c: Connection) => void): () => void;
  on(event: "settings", cb: (s: Settings) => void): () => void;
}

export const TERMS_VERSION = 1;
