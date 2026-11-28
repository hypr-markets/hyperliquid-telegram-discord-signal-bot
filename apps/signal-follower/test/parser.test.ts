import { describe, expect, it } from "vitest";
import { describeSignal, parseSignal, type Signal } from "../src/parser.ts";

const COINS = ["BTC", "ETH", "SOL", "kPEPE", "DOGE", "HYPE", "XRP", "S", "NOT", "AVAX", "LINK", "MOVE", "WIF"];
const ok = (text: string): Signal => {
  const r = parseSignal(text, COINS);
  if (!r.signal) throw new Error(`expected a signal from ${JSON.stringify(text)}, got: ${r.reason}`);
  return r.signal;
};
const no = (text: string): string => {
  const r = parseSignal(text, COINS);
  if (r.signal) throw new Error(`expected no signal from ${JSON.stringify(text)}, got ${JSON.stringify(r.signal)}`);
  return r.reason;
};

describe("opening signals", () => {
  it("LONG BTC", () => {
    expect(ok("LONG BTC")).toEqual({ action: "open", coin: "BTC", side: "long" });
  });

  it("lower case and extra words", () => {
    expect(ok("going short on eth now")).toEqual({ action: "open", coin: "ETH", side: "short" });
  });

  it("#ETH SHORT entry zone, stop, two targets and leverage", () => {
    expect(ok("#ETH SHORT entry 3500-3550 SL 3650 TP1 3400 TP2 3300 leverage 10x")).toEqual({
      action: "open",
      coin: "ETH",
      side: "short",
      entry: [3500, 3550],
      stopLoss: 3650,
      takeProfits: [3400, 3300],
      leverage: 10,
    });
  });

  it("Buy $SOL @ 150 stop 140 targets 160, 170", () => {
    expect(ok("Buy $SOL @ 150 stop 140 targets 160, 170")).toEqual({ action: "open", coin: "SOL", side: "long", entry: 150, stopLoss: 140, takeProfits: [160, 170] });
  });

  it("BTCUSDT Long Entry: 60000 Stoploss: 58000 Take-Profit: 62000", () => {
    expect(ok("BTCUSDT Long Entry: 60000 Stoploss: 58000 Take-Profit: 62000")).toEqual({ action: "open", coin: "BTC", side: "long", entry: 60000, stopLoss: 58000, takeProfits: [62000] });
  });

  it("emojis, line breaks and numbered targets", () => {
    const msg = "🚀🚀 #SOL/USDT 🟢 LONG\n\nEntry Zone: 148.5 - 151\n\nTargets:\n1) 155\n2) 160\n3) 170\n\n⛔ Stop-Loss: 142\n⚡ Leverage: Cross 5x";
    expect(ok(msg)).toEqual({ action: "open", coin: "SOL", side: "long", entry: [148.5, 151], stopLoss: 142, takeProfits: [155, 160, 170], leverage: 5 });
  });

  it("keycap emoji numbers are not prices", () => {
    const s = ok("$ETH SHORT\nEntry 4000\nTP:\n1️⃣ 3900\n2️⃣ 3800\nSL 4100");
    expect(s.takeProfits).toEqual([3900, 3800]);
    expect(s.stopLoss).toBe(4100);
  });

  it("thousands separators and en dashes", () => {
    expect(ok("BTC LONG entry 60,000 – 60,500 SL 58,500 TP 63,000")).toMatchObject({ entry: [60000, 60500], stopLoss: 58500, takeProfits: [63000] });
  });

  it("bybit style ticker with .P and x20 leverage", () => {
    expect(ok("BTCUSDT.P SELL x20 entry 101000 sl 103000 tp 97000")).toMatchObject({ coin: "BTC", side: "short", leverage: 20, entry: 101000, stopLoss: 103000, takeProfits: [97000] });
  });

  it("1000PEPE maps to kPEPE", () => {
    expect(ok("1000PEPEUSDT LONG entry 0.0125 SL 0.0118 TP 0.0135")).toMatchObject({ coin: "kPEPE", entry: 0.0125, stopLoss: 0.0118, takeProfits: [0.0135] });
  });

  it("ETH-PERP and percentages that are not prices", () => {
    expect(ok("ETH-PERP long @ 4000, SL 3900 (-2.5%), TP 4200 (+5%)")).toMatchObject({ coin: "ETH", entry: 4000, stopLoss: 3900, takeProfits: [4200] });
  });

  it("an unlabelled price right after the coin is the entry", () => {
    expect(ok("LONG HYPE 41.2 SL 39 TP 45")).toMatchObject({ coin: "HYPE", entry: 41.2, stopLoss: 39, takeProfits: [45] });
  });

  it("signal numbers and timeframes are ignored", () => {
    expect(ok("Signal #482 (4H chart)\n#AVAX LONG\nTP 30 SL 25")).toEqual({ action: "open", coin: "AVAX", side: "long", stopLoss: 25, takeProfits: [30] });
  });

  it("targets are sorted nearest first", () => {
    expect(ok("#DOGE short entry 0.40 tp 0.30 0.35 sl 0.42").takeProfits).toEqual([0.35, 0.3]);
  });

  it("a breakeven instruction inside a full signal is fine", () => {
    expect(ok("#LINK LONG entry 20 SL 19 TP 22, 24. Move SL to breakeven after TP1")).toMatchObject({ coin: "LINK", entry: 20, stopLoss: 19 });
  });

  it("tickers that are also English words only count with # or $", () => {
    expect(ok("Long $NOT entry 0.005 sl 0.0045 tp 0.006")).toMatchObject({ coin: "NOT" });
    expect(ok("Do not miss this: LONG BTC")).toMatchObject({ coin: "BTC" });
  });
});

describe("closing signals", () => {
  it("close ETH", () => {
    expect(ok("close ETH")).toEqual({ action: "close", coin: "ETH" });
  });
  it("close long BTC names the side", () => {
    expect(ok("Close long BTC now ✅")).toEqual({ action: "close", coin: "BTC", side: "long" });
    expect(ok("#SOL short closed")).toEqual({ action: "close", coin: "SOL", side: "short" });
  });
  it("Close all", () => {
    expect(ok("Close all")).toEqual({ action: "closeAll" });
    expect(ok("⚠️ CLOSE ALL POSITIONS NOW")).toEqual({ action: "closeAll" });
  });
});

describe("messages that are rejected", () => {
  it("chatter", () => expect(no("Good morning traders! Big week ahead")).toMatch(/direction/i));
  it("no coin", () => expect(no("Going long here, entry 100")).toMatch(/coin/i));
  it("coin not on Hyperliquid", () => expect(no("#FAKECOIN LONG entry 1.2")).toMatch(/not a Hyperliquid perp/));
  it("two coins", () => expect(no("LONG BTC and ETH")).toMatch(/several coins/));
  it("both directions", () => expect(no("#BTC long or short? entry 100000")).toMatch(/both long and short/));
  it("stop loss on the wrong side", () => expect(no("#ETH LONG entry 4000 SL 4100 TP 4200")).toMatch(/wrong side/));
  it("target on the wrong side", () => expect(no("#ETH SHORT entry 4000 SL 4100 TP 4200")).toMatch(/wrong side/));
  it("prices that do not fit together", () => expect(no("#SOL LONG entry 150 SL 140 TP 160170")).toMatch(/do not fit/));
  it("results", () => expect(no("#ETH TP1 hit ✅ +45%")).toMatch(/result update/));
  it("stop moves", () => expect(no("#BTC move SL to entry")).toMatch(/Stop-loss updates/));
  it("partial closes", () => expect(no("Close 50% of ETH")).toMatch(/Partial/));
  it("close with no coin", () => expect(no("close it")).toMatch(/Close without a coin/));
  it("close all longs", () => expect(no("close all longs")).toMatch(/only longs/));
  it("cancel", () => expect(no("Cancel the ETH long")).toMatch(/Cancel/));
  it("empty", () => expect(no("   ")).toMatch(/Empty/));
});

describe("describeSignal", () => {
  it("reads like the message", () => {
    expect(describeSignal(ok("#ETH SHORT entry 3500-3550 SL 3650 TP1 3400 TP2 3300 leverage 10x"))).toBe("Short ETH · entry 3500-3550 · SL 3650 · TP 3400, 3300 · 10x");
    expect(describeSignal({ action: "closeAll" })).toBe("Close all");
  });
});
