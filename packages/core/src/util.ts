/** Small helpers shared by the strategies. */

export function newCloid(): `0x${string}` {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return `0x${[...bytes].map((b) => b.toString(16).padStart(2, "0")).join("")}`;
}

export function usd(n: number, digits = 2): string {
  const sign = n < 0 ? "-" : "";
  return `${sign}$${Math.abs(n).toLocaleString("en-US", { minimumFractionDigits: digits, maximumFractionDigits: digits })}`;
}

export function pct(fraction: number, digits = 2): string {
  return `${(fraction * 100).toFixed(digits)}%`;
}

export function price(n: number): string {
  if (!Number.isFinite(n)) return "-";
  const abs = Math.abs(n);
  const d = abs >= 1000 ? 1 : abs >= 1 ? 3 : abs >= 0.01 ? 5 : 8;
  return n.toLocaleString("en-US", { maximumFractionDigits: d });
}

export function tone(n: number): "up" | "down" | "neutral" {
  return n > 0 ? "up" : n < 0 ? "down" : "neutral";
}

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Typed access to the strategy state bag. */
export function stateOf<T extends object>(ctx: { state: Record<string, unknown> }, init: () => T): T {
  const key = "__s";
  if (!ctx.state[key]) ctx.state[key] = init();
  return ctx.state[key] as T;
}
