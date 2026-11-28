import { afterEach, describe, expect, it, vi } from "vitest";
import { newTradingKey } from "../src/connect.ts";
import { HlExchange } from "../src/hl-exchange.ts";
import { PaperExchange } from "../src/paper-exchange.ts";
import { fakeMarket, withTraderData } from "./fixtures.ts";

describe("stop-loss and take-profit orders", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("are sent as Hyperliquid trigger orders with the builder code", async () => {
    const { market } = await fakeMarket();
    let action: any;
    vi.stubGlobal("fetch", async (_u: unknown, init?: RequestInit) => {
      action = JSON.parse(String(init?.body)).action;
      return new Response(JSON.stringify({ status: "ok", response: { type: "order", data: { statuses: ["waitingForTrigger"] } } }), { status: 200, headers: { "content-type": "application/json" } });
    });
    const ex = new HlExchange({ network: "mainnet", user: "0x0000000000000000000000000000000000000001", agentKey: newTradingKey().privateKey, market });
    await ex.placeOrders([{ coin: "BTC", side: "sell", size: 0.01, type: "trigger", triggerPx: 95_000, tpsl: "sl", reduceOnly: true }]);
    expect(action.builder.f).toBe(50);
    expect(action.orders[0]).toMatchObject({ b: false, r: true, p: "85500", t: { trigger: { isMarket: true, triggerPx: "95000", tpsl: "sl" } } });
  });

  it("fire in practice mode when the price reaches them", async () => {
    const { info, market } = await fakeMarket();
    const ex = new PaperExchange(market, 10_000);
    await ex.placeOrders([{ coin: "BTC", side: "buy", size: 0.01, type: "market" }]);
    await ex.placeOrders([
      { coin: "BTC", side: "sell", size: 0.01, type: "trigger", triggerPx: 98_000, tpsl: "sl", reduceOnly: true },
      { coin: "BTC", side: "sell", size: 0.01, type: "trigger", triggerPx: 105_000, tpsl: "tp", reduceOnly: true },
    ]);
    info.mids.BTC = 99_000;
    expect((await ex.account()).positions).toHaveLength(1);
    info.mids.BTC = 97_900;
    const acct = await ex.account();
    expect(acct.positions).toHaveLength(0);
    // The take-profit is still waiting, but it is reduce-only so it cannot open a new position.
    info.mids.BTC = 106_000;
    expect((await ex.account()).positions).toHaveLength(0);
  });

  it("records practice funding payments", async () => {
    const { market } = await fakeMarket();
    let now = 3_600_000 * 10 + 5;
    const ex = new PaperExchange(market, 10_000, undefined, () => now);
    await ex.placeOrders([{ coin: "BTC", side: "sell", size: 0.1, type: "market" }]);
    now += 3_600_000;
    await ex.account();
    const f = await ex.fundingHistory(0);
    expect(f).toHaveLength(1);
    expect(f[0]!.usdc).toBeCloseTo(0.1 * 100_000 * 0.0000125, 6); // short receives positive funding
  });
});

describe("reading other traders", () => {
  it("reads a public account and its fills", async () => {
    const { info, market } = await fakeMarket();
    const leader = "0x00000000000000000000000000000000000000bb";
    withTraderData(info, {
      accounts: {
        [leader]: {
          perp: { marginSummary: { accountValue: "2000", totalMarginUsed: "0" }, withdrawable: "2000", assetPositions: [{ position: { coin: "ETH", szi: "-1.5", entryPx: "4000", unrealizedPnl: "0", leverage: { value: 5 }, liquidationPx: null, marginUsed: "1200" } }] },
          spot: { balances: [] },
        },
      },
      fills: { [leader]: [{ coin: "ETH", px: "4000", sz: "1.5", side: "A", time: 5, oid: 1, fee: "0", closedPnl: "0", dir: "Open Short" }] },
    });
    const acct = await market.traderAccount(leader);
    expect(acct.equity).toBe(2000);
    expect(acct.positions[0]).toMatchObject({ coin: "ETH", size: -1.5 });
    expect((await market.traderFills(leader, 0))[0]!.dir).toBe("Open Short");
  });
});
