import { afterEach, describe, expect, it, vi } from "vitest";
import { BUILDER, BUILDER_ADDRESS, BUILDER_FEE_TENTHS_BP, builderApproved } from "../src/builder.ts";
import { checkConnection, connectLink, newTradingKey } from "../src/connect.ts";
import { BotEngine } from "../src/engine.ts";
import { buildWireOrders, HlExchange } from "../src/hl-exchange.ts";
import { roundPrice, roundSize, toWire } from "../src/market.ts";
import { PaperExchange } from "../src/paper-exchange.ts";
import { GuardedExchange } from "../src/risk.ts";
import { summarizeAccount } from "../src/account.ts";
import type { AppDefinition } from "../src/strategy.ts";
import { fakeMarket } from "./fixtures.ts";

describe("builder code", () => {
  it("is the platform builder at 0.05%", () => {
    expect(BUILDER_ADDRESS).toBe("0xeA6Ffd17204a06133a91482B15A185CfAD5E743a");
    expect(BUILDER_FEE_TENTHS_BP).toBe(50);
    expect(builderApproved(50)).toBe(true);
    expect(builderApproved(49)).toBe(false);
    expect(builderApproved(null)).toBe(false);
  });

  afterEach(() => vi.unstubAllGlobals());

  it("is attached to every live order the app signs", async () => {
    const { market } = await fakeMarket();
    const bodies: { url: string; body: any }[] = [];
    vi.stubGlobal("fetch", async (url: string | URL | Request, init?: RequestInit) => {
      bodies.push({ url: String(url), body: JSON.parse(String(init?.body)) });
      return new Response(
        JSON.stringify({ status: "ok", response: { type: "order", data: { statuses: [{ resting: { oid: 7 } }, { filled: { totalSz: "0.1", avgPx: "4001", oid: 8 } }] } } }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    });
    const { privateKey } = newTradingKey();
    const ex = new HlExchange({ network: "mainnet", user: "0x0000000000000000000000000000000000000001", agentKey: privateKey, market });
    const res = await ex.placeOrders([
      { coin: "BTC", side: "buy", size: 0.001, type: "limit", price: 95_000.123 },
      { coin: "ETH", side: "sell", size: 0.1, type: "market" },
    ]);
    expect(res.map((r) => r.status)).toEqual(["resting", "filled"]);
    const exch = bodies.find((b) => b.url.endsWith("/exchange"))!;
    expect(exch.body.action.type).toBe("order");
    expect(exch.body.action.builder).toEqual({ b: BUILDER.b.toLowerCase(), f: 50 });
    expect(exch.body.action.orders[0]).toMatchObject({ a: 0, b: true, p: "95000", s: "0.001", r: false, t: { limit: { tif: "Gtc" } } });
    expect(exch.body.action.orders[1]).toMatchObject({ a: 1, b: false, p: "3960", t: { limit: { tif: "Ioc" } } });
  });

  it("reports per-order errors from a partly failed batch", async () => {
    const { market } = await fakeMarket();
    vi.stubGlobal("fetch", async () =>
      new Response(JSON.stringify({ status: "ok", response: { type: "order", data: { statuses: [{ resting: { oid: 1 } }, { error: "Insufficient margin" }] } } }), { status: 200, headers: { "content-type": "application/json" } }),
    );
    const ex = new HlExchange({ network: "mainnet", user: "0x0000000000000000000000000000000000000001", agentKey: newTradingKey().privateKey, market });
    const res = await ex.placeOrders([
      { coin: "BTC", side: "buy", size: 0.001, type: "limit", price: 95_000 },
      { coin: "BTC", side: "buy", size: 0.001, type: "limit", price: 94_000 },
    ]);
    expect(res[0]!.status).toBe("resting");
    expect(res[1]).toMatchObject({ status: "rejected", error: "Insufficient margin" });
  });
});

describe("tick and lot rules", () => {
  it("rounds prices to 5 significant figures and max decimals", () => {
    expect(roundPrice(95_000.123, 5, false)).toBe(95_000);
    expect(roundPrice(1.234567, 0, false)).toBe(1.2346);
    expect(roundPrice(0.0001234567, 0, false)).toBe(0.000123);
    expect(roundPrice(0.0001234567, 0, true)).toBe(0.00012346);
    expect(roundPrice(40.123456, 2, true)).toBe(40.123);
  });
  it("rounds sizes down", () => {
    expect(roundSize(0.0012999, 5)).toBe(0.00129);
    expect(roundSize(3, 0)).toBe(3);
  });
  it("writes plain decimals", () => {
    expect(toWire(1e-7)).toBe("0.0000001");
    expect(toWire(95000)).toBe("95000");
  });
  it("refuses orders under $10", async () => {
    const { market } = await fakeMarket();
    await expect(buildWireOrders(market, [{ coin: "BTC", side: "buy", size: 0.00005, type: "limit", price: 100_000 }])).rejects.toThrow(/minimum/);
  });
  it("resolves friendly spot names", async () => {
    const { market } = await fakeMarket();
    expect(market.spot("btc")?.coin).toBe("@142");
    expect(market.spot("HYPE")?.assetId).toBe(10_107);
    expect(market.perp("eth-perp")?.assetId).toBe(1);
  });
});

describe("practice exchange", () => {
  it("fills resting orders when the price reaches them and charges fees including the builder fee", async () => {
    const { info, market } = await fakeMarket();
    const ex = new PaperExchange(market, 10_000);
    const [r] = await ex.placeOrders([{ coin: "BTC", side: "buy", size: 0.01, type: "limit", price: 99_000 }]);
    expect(r!.status).toBe("resting");
    info.mids.BTC = 98_900;
    const acct = await ex.account();
    expect(acct.positions[0]).toMatchObject({ coin: "BTC", size: 0.01, entryPx: 99_000 });
    const [fill] = await ex.fills(0);
    expect(fill!.builderFee).toBeCloseTo(990 * 0.0005, 6);
    expect(fill!.fee).toBeCloseTo(990 * 0.00015, 6);
    info.mids.BTC = 100_000;
    const [c] = await ex.placeOrders([{ coin: "BTC", side: "sell", size: 0.01, type: "market", reduceOnly: true }]);
    expect(c!.status).toBe("filled");
    const after = await ex.account();
    expect(after.positions).toHaveLength(0);
    expect(after.equity).toBeGreaterThan(10_000);
    expect(after.equity).toBeLessThan(10_010);
  });
  it("buys and sells spot", async () => {
    const { market } = await fakeMarket();
    const ex = new PaperExchange(market, 1000);
    const [b] = await ex.placeOrders([{ coin: "@107", side: "buy", size: 10, type: "market" }]);
    expect(b!.status).toBe("filled");
    const acct = await ex.account();
    expect(acct.spot.find((s) => s.token === "HYPE")?.total).toBe(10);
    const [s] = await ex.placeOrders([{ coin: "@107", side: "sell", size: 11, type: "market" }]);
    expect(s).toMatchObject({ status: "rejected" });
  });
});

describe("safety limits", () => {
  it("blocks orders above the order and position limits", async () => {
    const { market } = await fakeMarket();
    const paper = new PaperExchange(market, 10_000);
    const g = new GuardedExchange(paper, market, { maxLossUsd: 0, maxOrderUsd: 500, maxPositionUsd: 800, closeOnStop: false });
    const res = await g.placeOrders([
      { coin: "BTC", side: "buy", size: 0.006, type: "market" },
      { coin: "BTC", side: "buy", size: 0.004, type: "market" },
      { coin: "BTC", side: "buy", size: 0.0045, type: "market" },
    ]);
    expect(res.map((r) => r.status)).toEqual(["rejected", "filled", "rejected"]);
    g.setEnabled(false);
    expect((await g.placeOrders([{ coin: "BTC", side: "sell", size: 0.001, type: "market" }]))[0]!.status).toBe("rejected");
  });
});

describe("engine", () => {
  it("stops at the loss limit and closes what the bot opened", async () => {
    const { info, market } = await fakeMarket();
    const paper = new PaperExchange(market, 10_000);
    const app: AppDefinition<{ size: number }> = {
      id: "t",
      name: "T",
      agentName: "T",
      tagline: "",
      description: "",
      fields: [],
      defaults: { size: 0.1 },
      validate: () => [],
      create: () => ({
        async tick(ctx, c) {
          const acct = await ctx.ex.account();
          if (!acct.positions.length) await ctx.ex.placeOrders([{ coin: "BTC", side: "buy", size: c.size, type: "market" }]);
        },
        status: () => ({ headline: "ok" }),
      }),
    };
    const engine = new BotEngine({ app, exchange: paper, market });
    await engine.start({ size: 0.1 }, { maxLossUsd: 200, maxOrderUsd: 0, maxPositionUsd: 0, closeOnStop: true });
    await engine.tick();
    expect((await paper.account()).positions).toHaveLength(1);
    info.mids.BTC = 97_000;
    await engine.tick();
    expect(engine.running).toBe(false);
    expect(engine.status().stopReason).toMatch(/Loss limit/);
    expect((await paper.account()).positions).toHaveLength(0);
    expect(engine.status().builderFees).toBeGreaterThan(0);
  });
});

describe("accounts", () => {
  const perp = {
    marginSummary: { accountValue: "500", totalMarginUsed: "100" },
    withdrawable: "400",
    assetPositions: [{ position: { coin: "BTC", szi: "0.01", entryPx: "100000", unrealizedPnl: "5", leverage: { value: 10 }, liquidationPx: "90000", marginUsed: "100" } }],
  };
  const spot = { balances: [{ coin: "USDC", total: "1000", hold: "0" }], tokenToAvailableAfterMaintenance: [[0, "900"]] as [number, string][] };
  it("adds spot USDC in standard mode", () => {
    expect(summarizeAccount(perp, spot, "default").equity).toBe(1500);
  });
  it("uses the spot balance alone in unified mode", () => {
    const a = summarizeAccount(perp, spot, "unifiedAccount");
    expect(a.equity).toBe(1000);
    expect(a.available).toBe(900);
  });
});

describe("connect", () => {
  it("links to the connect page with the agent and fee", () => {
    const url = new URL(connectLink({ app: "grid-bot", agentAddress: "0xabc", agentName: "Hypr Grid", network: "mainnet" }));
    expect(url.searchParams.get("builder")).toBe(BUILDER_ADDRESS);
    expect(url.searchParams.get("fee")).toBe("0.05%");
    expect(url.searchParams.get("agent")).toBe("0xabc");
  });
  it("is ready only when the key AND the fee are approved", async () => {
    const user = "0x00000000000000000000000000000000000000aa" as const;
    let fee = 0;
    const info = {
      userRole: async () => ({ role: "agent", data: { user } }),
      maxBuilderFee: async () => fee,
    };
    expect(await checkConnection(info, "0x01" as never)).toEqual({ state: "needs-fee", user });
    fee = 50;
    expect(await checkConnection(info, "0x01" as never)).toEqual({ state: "ready", user });
    expect(await checkConnection({ ...info, userRole: async () => ({ role: "missing" }) }, "0x01" as never)).toEqual({ state: "waiting" });
  });
});
