import { describe, expect, it } from "vitest";
import { BotEngine } from "../src/engine.ts";
import { PaperExchange } from "../src/paper-exchange.ts";
import type { AppDefinition } from "../src/strategy.ts";
import { fakeMarket } from "./fixtures.ts";

const NO_RISK = { maxLossUsd: 0, maxOrderUsd: 0, maxPositionUsd: 0, closeOnStop: false };

/** A bot that buys 0.01 BTC once, rests a buy below and puts a stop-loss under it. */
const app: AppDefinition<{ failStart?: boolean }> = {
  id: "t",
  name: "T",
  agentName: "T",
  tagline: "",
  description: "",
  fields: [],
  defaults: {},
  validate: () => [],
  create: () => ({
    async start(ctx, c) {
      await ctx.ex.placeOrders([{ coin: "BTC", side: "buy", size: 0.01, type: "limit", price: 90_000 }]);
      if (c.failStart) throw new Error("boom");
    },
    async tick(ctx) {
      const s = ctx.state as { done?: boolean };
      if (s.done) return;
      s.done = true;
      await ctx.ex.placeOrders([
        { coin: "BTC", side: "buy", size: 0.01, type: "market" },
        { coin: "BTC", side: "sell", size: 0.01, type: "trigger", triggerPx: 95_000, tpsl: "sl", reduceOnly: true },
      ]);
    },
    status: () => ({}),
  }),
};

describe("stopping a bot", () => {
  it("cancels only the bot's orders and keeps its stop-loss while the position stays open", async () => {
    const { market } = await fakeMarket();
    const paper = new PaperExchange(market, 10_000);
    // The trader's own resting order on the same market.
    const [mine] = await paper.placeOrders([{ coin: "BTC", side: "buy", size: 0.002, type: "limit", price: 80_000 }]);
    const engine = new BotEngine({ app, exchange: paper, market });
    await engine.start({}, NO_RISK);
    await engine.tick();
    expect(await paper.openOrders()).toHaveLength(3);
    await engine.stop("Stopped by you", { cancelOrders: true, closePositions: false });
    const left = await paper.openOrders();
    expect(left.map((o) => o.oid).sort()).toEqual([mine!.status === "resting" ? mine!.oid : -1, left.find((o) => o.trigger)!.oid].sort());
    expect(left.find((o) => o.trigger)?.trigger?.tpsl).toBe("sl");
    expect((await paper.account()).positions[0]!.size).toBeCloseTo(0.01, 8);
  });

  it("closes only the bot's part of a position", async () => {
    const { market } = await fakeMarket();
    const paper = new PaperExchange(market, 10_000);
    await paper.placeOrders([{ coin: "BTC", side: "buy", size: 0.005, type: "market" }]); // the trader's own
    const engine = new BotEngine({ app, exchange: paper, market });
    await engine.start({}, NO_RISK);
    await engine.tick();
    expect((await paper.account()).positions[0]!.size).toBeCloseTo(0.015, 8);
    await engine.stop("Stopped by you", { cancelOrders: true, closePositions: true });
    expect((await paper.account()).positions[0]!.size).toBeCloseTo(0.005, 8);
    expect(await paper.openOrders()).toHaveLength(0);
  });

  it("cleans up after a failed start", async () => {
    const { market } = await fakeMarket();
    const paper = new PaperExchange(market, 10_000);
    const engine = new BotEngine({ app, exchange: paper, market });
    await expect(engine.start({ failStart: true }, NO_RISK)).rejects.toThrow("boom");
    expect(engine.running).toBe(false);
    expect(await paper.openOrders()).toHaveLength(0);
  });

  it("keeps practice positions on whole lots", async () => {
    const { market } = await fakeMarket();
    const paper = new PaperExchange(market, 10_000);
    await paper.placeOrders([{ coin: "ETH", side: "buy", size: 0.05, type: "market" }, { coin: "ETH", side: "buy", size: 0.0512, type: "market" }]);
    await paper.placeOrders([{ coin: "ETH", side: "sell", size: 0.1012, type: "market", reduceOnly: true }]);
    expect((await paper.account()).positions).toHaveLength(0);
  });
});
