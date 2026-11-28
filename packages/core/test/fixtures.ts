import { MarketData, type MarketInfoApi } from "../src/market.ts";

/** A small fake Hyperliquid: BTC and ETH perps, UBTC/USDC and HYPE/USDC spot, prices you can move. */
export function fakeInfo(mids: Record<string, number> = { BTC: 100_000, ETH: 4000, "@142": 100_000, "@107": 40 }) {
  const api: MarketInfoApi & { mids: Record<string, number>; fundingRates: Record<string, number> } = {
    mids,
    fundingRates: { BTC: 0.0000125, ETH: 0.0001 },
    async meta() {
      return {
        universe: [
          { name: "BTC", szDecimals: 5, maxLeverage: 40 },
          { name: "ETH", szDecimals: 4, maxLeverage: 25 },
        ],
      };
    },
    async spotMeta() {
      return {
        tokens: [
          { name: "USDC", index: 0, szDecimals: 8 },
          { name: "HYPE", index: 150, szDecimals: 2 },
          { name: "UBTC", index: 197, szDecimals: 5 },
        ],
        universe: [
          { name: "@107", tokens: [150, 0], index: 107 },
          { name: "@142", tokens: [197, 0], index: 142 },
        ],
      };
    },
    async allMids() {
      return Object.fromEntries(Object.entries(api.mids).map(([k, v]) => [k, String(v)]));
    },
    async metaAndAssetCtxs() {
      return [
        { universe: [{ name: "BTC" }, { name: "ETH" }] },
        [
          { funding: String(api.fundingRates.BTC), markPx: String(api.mids.BTC), openInterest: "100", dayNtlVlm: "1000000" },
          { funding: String(api.fundingRates.ETH), markPx: String(api.mids.ETH), openInterest: "100", dayNtlVlm: "1000000" },
        ],
      ];
    },
  };
  return api;
}

export async function fakeMarket(mids?: Record<string, number>) {
  const info = fakeInfo(mids);
  const market = new MarketData(info, 0);
  await market.load();
  return { info, market };
}

/** Adds candles and other-trader reads to a fake info API. */
export function withTraderData(
  api: ReturnType<typeof fakeInfo>,
  data: {
    candles?: { t: number; o: number; h: number; l: number; c: number; v?: number }[];
    accounts?: Record<string, { perp: unknown; spot: unknown; abstraction?: string }>;
    fills?: Record<string, unknown[]>;
  },
) {
  return Object.assign(api, {
    async candleSnapshot() {
      return (data.candles ?? []).map((k) => ({ t: k.t, T: k.t + 60_000, o: String(k.o), h: String(k.h), l: String(k.l), c: String(k.c), v: String(k.v ?? 0) }));
    },
    async clearinghouseState({ user }: { user: string }) {
      return data.accounts?.[user.toLowerCase()]?.perp ?? { marginSummary: { accountValue: "0", totalMarginUsed: "0" }, withdrawable: "0", assetPositions: [] };
    },
    async spotClearinghouseState({ user }: { user: string }) {
      return data.accounts?.[user.toLowerCase()]?.spot ?? { balances: [] };
    },
    async userAbstraction({ user }: { user: string }) {
      return data.accounts?.[user.toLowerCase()]?.abstraction ?? "default";
    },
    async userFillsByTime({ user }: { user: string }) {
      return data.fills?.[user.toLowerCase()] ?? [];
    },
  });
}
