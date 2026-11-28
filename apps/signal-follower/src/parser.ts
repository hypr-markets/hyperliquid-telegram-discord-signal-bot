/**
 * Reads a trade signal out of a chat message. Pure: no I/O, no clock.
 *
 * It understands the common shapes signal channels use ("LONG BTC", "#ETH SHORT entry 3500-3550 SL 3650 TP1 3400",
 * "Buy $SOL @ 150 stop 140 targets 160, 170", "BTCUSDT Long Entry: 60000 Stoploss: 58000 Take-Profit: 62000",
 * "close ETH", "Close all"), with emojis, line breaks and any letter case. When a message could mean more than one
 * thing it is rejected with a reason instead of guessed at: a wrong guess places a real order.
 */

export type SignalSide = "long" | "short";

export interface Signal {
  action: "open" | "close" | "closeAll";
  /** Hyperliquid perp name ("BTC", "kPEPE"). Not set for closeAll. */
  coin?: string;
  /** Always set for open; set for close only when the message names the side ("close long ETH"). */
  side?: SignalSide;
  /** One price, or a [low, high] zone. */
  entry?: number | [number, number];
  stopLoss?: number;
  /** Nearest target first. */
  takeProfits?: number[];
  leverage?: number;
}

export type ParseResult = { signal: Signal; reason?: undefined } | { signal: null; reason: string };

/** Words that are also Hyperliquid tickers but appear in normal sentences. Only matched with # or $ or a pair suffix. */
const PLAIN_WORDS = new Set([
  "A", "AI", "ALL", "AND", "ANY", "ARE", "AT", "BE", "BIG", "BUY", "BY", "CAN", "CHART", "CLOSE", "CROSS", "DO", "DOGS",
  "DONE", "ENTRY", "FOR", "FREE", "GO", "GAS", "GOOD", "HIT", "HOLD", "I", "IF", "IN", "IO", "IS", "IT", "LEV", "LONG",
  "ME", "MOVE", "MY", "NEW", "NO", "NOT", "NOW", "OF", "OK", "ON", "ONE", "OR", "OUT", "PEOPLE", "PRICE", "RISK", "S",
  "SAFE", "SELL", "SET", "SHORT", "SL", "SO", "STOP", "SUN", "THE", "TO", "TP", "UP", "US", "USD", "USDT", "USDC", "W",
  "WE", "WIN", "X", "YOU", "ZONE", "TAKE", "PROFIT", "TARGET", "TARGETS", "LEVERAGE", "SPOT", "PERP", "FUTURES", "SIGNAL",
  "BTCUSD", "MARKET", "LIMIT", "NEAR", "AROUND", "CMP", "BEST", "MAX", "MIN", "HIGH", "LOW", "OPEN", "TRADE", "VIP",
  "ALERT", "NEWS", "PUMP", "MOON", "TIME", "NOW", "TOP", "BOTTOM", "ISOLATED", "EXIT", "BREAKOUT", "SETUP", "BULL",
  "BEAR", "BULLISH", "BEARISH", "TREND", "SUPPORT", "RESISTANCE", "ZETA", "MEME", "NEIRO",
]);

const PAIR_SUFFIX = /(?:[\/\-_]?(?:USDT|USDC|BUSD|USD|PERP))$/;

/** Builds the lookup table from Hyperliquid's perp names (case-insensitive). */
function coinTable(known: readonly string[]): Map<string, string> {
  const t = new Map<string, string>();
  for (const k of known) t.set(k.toUpperCase(), k);
  return t;
}

interface CoinHit {
  coin: string | null;
  /** The cleaned base name ("XYZ") when the coin is not on Hyperliquid. */
  base: string;
  /** Written as a ticker on purpose: #ETH, $SOL, BTCUSDT, ETH-PERP. */
  strong: boolean;
  raw: string;
}

function readCoin(raw: string, table: Map<string, string>): CoinHit | null {
  let t = raw;
  let strong = false;
  if (/^[#$]/.test(t)) {
    strong = true;
    t = t.replace(/^[#$]+/, "");
  }
  if (t.endsWith(".P")) {
    t = t.slice(0, -2);
    strong = true;
  }
  for (let i = 0; i < 2; i++) {
    const s = t.replace(PAIR_SUFFIX, "");
    if (s !== t && s.length > 0) {
      t = s;
      strong = true;
    }
  }
  t = t.replace(/[\/\-_.]+$/, "");
  if (!/^[A-Z0-9]{1,15}$/.test(t) || /^\d+(\.\d+)?$/.test(t)) return null;
  const direct = table.get(t);
  if (direct) return { coin: direct, base: t, strong, raw };
  // 1000PEPE / 1000BONK on other exchanges are kPEPE / kBONK on Hyperliquid.
  const m = /^1000(\w+)$/.exec(t);
  if (m) {
    const k = table.get(`K${m[1]}`);
    if (k) return { coin: k, base: t, strong, raw };
  }
  return { coin: null, base: t, strong, raw };
}

const KEYCAP = 0x20e3;
const VS16 = 0xfe0f;
const FULLWIDTH_COLON = 0xff1a;
/** Hyphen, non-breaking hyphen, figure dash, en dash, em dash, horizontal bar, minus sign. */
const DASHES = new Set([0x2010, 0x2011, 0x2012, 0x2013, 0x2014, 0x2015, 0x2212]);

/** Uppercases, turns emoji and fancy punctuation into spaces, and joins thousands separators ("60,000"). */
export function normalize(text: string): string {
  const chars = [...text.normalize("NFKC")];
  const out: string[] = [];
  for (let i = 0; i < chars.length; i++) {
    const c = chars[i]!;
    const code = c.codePointAt(0)!;
    // Keycap emoji (digit + optional variation selector + combining keycap) are list numbers, not prices.
    if (/[0-9#*]/.test(c) && (chars[i + 1]?.codePointAt(0) === KEYCAP || (chars[i + 1]?.codePointAt(0) === VS16 && chars[i + 2]?.codePointAt(0) === KEYCAP))) {
      out.push(" ");
      i += chars[i + 1]?.codePointAt(0) === VS16 ? 2 : 1;
      continue;
    }
    if (DASHES.has(code)) out.push("-");
    else if (code === FULLWIDTH_COLON) out.push(":");
    else if (code === 10 || (code >= 0x20 && code <= 0x7e)) out.push(c);
    else out.push(" ");
  }
  let t = out.join("");
  t = t.toUpperCase();
  // 60,000 -> 60000 (a comma followed by a space is a list: "160, 170").
  t = t.replace(/(?<![\d.,])\d{1,3}(?:,\d{3})+(?!\d|,\d)/g, (m) => m.replace(/,/g, ""));
  return t;
}

function fmt(n: number): string {
  return String(Number(n.toPrecision(8)));
}

/**
 * Parses one message. `knownCoins` is Hyperliquid's perp list (MarketData.perps().map(m => m.coin)).
 */
export function parseSignal(text: string, knownCoins: readonly string[]): ParseResult {
  if (!text || !text.trim()) return { signal: null, reason: "Empty message" };
  if (text.length > 4000) return { signal: null, reason: "Message is too long to be a signal" };
  const table = coinTable(knownCoins);
  const t = normalize(text);

  // ---- Coins ----
  const rawTokens = t.split(/[\s,;:()\[\]{}|!?*"'=+<>]+/).filter(Boolean);
  const hits: CoinHit[] = [];
  for (const raw of rawTokens) {
    const clean = raw.replace(/^[^A-Z0-9#$]+|[^A-Z0-9.]+$/g, "");
    if (!clean) continue;
    const h = readCoin(clean, table);
    if (h) hits.push(h);
  }
  const strong = hits.filter((h) => h.strong);
  let candidates = strong.length ? strong : hits.filter((h) => h.coin && !PLAIN_WORDS.has(h.base));
  const unknownStrong = strong.filter((h) => !h.coin);
  candidates = candidates.filter((h) => h.coin);
  const coins = [...new Set(candidates.map((h) => h.coin!))];

  // ---- What kind of message ----
  const closeAll = /\b(CLOSE|EXIT)\s+(ALL|EVERYTHING|ALL\s+POSITIONS|ALL\s+TRADES)\b/.test(t) || /\bCLOSE\s*-?\s*ALL\b/.test(t);
  const closeWord = /\b(CLOSE|CLOSED|CLOSING|EXIT)\b/.test(t);
  // "close long BTC", "close BTC long", "BTC long closed": the direction word names the side being closed.
  const closeSideRes = [/\b(?:CLOSE|EXIT)\s+(?:(?:[#$]?[A-Z0-9]+)\s+)?(LONG|SHORT|LONGS|SHORTS)\b/, /\b(LONG|SHORT)\s+(?:POSITION\s+)?(?:CLOSED|CLOSE|CLOSING)\b/];
  let closeSide: string | undefined;
  let dirText = t;
  for (const re of closeSideRes) {
    const m = re.exec(dirText);
    if (m && !closeSide) {
      closeSide = m[1];
      dirText = dirText.replace(m[0], " ");
    }
  }
  const longs = (dirText.match(/\b(LONG|BUY|BUYING|LONGING)\b/g) ?? []).length;
  const shorts = (dirText.match(/\b(SHORT|SELL|SELLING|SHORTING)\b/g) ?? []).length;

  if (closeAll) {
    if (/\b(LONGS?|SHORTS?)\b/.test(t)) return { signal: null, reason: "Closing only longs or only shorts is not supported" };
    if (longs || shorts) return { signal: null, reason: "Says close all and also open a trade; not sure which" };
    return { signal: { action: "closeAll" } };
  }

  if (closeWord) {
    if (/\b(CLOSE|EXIT)\s+(\d+(\.\d+)?\s*%|HALF|PARTIAL|PARTIALLY|SOME)/.test(t) || /\bPARTIAL(LY)?\s+(CLOSE|PROFIT)/.test(t)) {
      return { signal: null, reason: "Partial closes are not supported" };
    }
    if (longs || shorts) return { signal: null, reason: "Mentions both closing and opening a trade; not sure which" };
    if (unknownStrong.length && !coins.length) return { signal: null, reason: `${unknownStrong[0]!.base} is not a Hyperliquid perp` };
    if (!coins.length) return { signal: null, reason: 'Close without a coin: name the coin or say "close all"' };
    if (coins.length > 1) return { signal: null, reason: `Mentions several coins (${coins.join(", ")})` };
    const sig: Signal = { action: "close", coin: coins[0]! };
    if (closeSide) sig.side = closeSide.startsWith("LONG") ? "long" : "short";
    return { signal: sig };
  }

  const slUpdate = /\b(MOVE|MOVED|MOVING|TRAIL|TRAILING)\s+(THE\s+)?(SL|STOP|STOPLOSS|STOP\s*LOSS)\b|\b(SL|STOP)\s+(TO|AT)\s+(ENTRY|BE|BREAKEVEN|BREAK\s*EVEN)\b|\bBREAK\s*EVEN\b/.test(t);
  if (slUpdate && !longs && !shorts) return { signal: null, reason: "Stop-loss updates are not supported yet" };
  if (/\b(CANCEL|CANCELLED|CANCELED|CANCELING|CANCELLING)\b/.test(t)) return { signal: null, reason: "Cancel messages are not supported; manage that trade yourself" };
  if (!longs && !shorts) {
    if (/\b(HIT|REACHED|ACHIEVED|DONE|PROFIT\s+OF|PROFITS?\s+BOOKED|SMASHED)\b/.test(t)) return { signal: null, reason: "Looks like a result update, not a new signal" };
    return { signal: null, reason: "No direction found (LONG / SHORT or BUY / SELL)" };
  }
  if (longs && shorts) return { signal: null, reason: "Mentions both long and short" };
  const side: SignalSide = longs ? "long" : "short";

  if (!coins.length) {
    if (unknownStrong.length) return { signal: null, reason: `${unknownStrong[0]!.base} is not a Hyperliquid perp` };
    return { signal: null, reason: "No coin found" };
  }
  if (coins.length > 1) return { signal: null, reason: `Mentions several coins (${coins.join(", ")})` };
  const coin = coins[0]!;

  // ---- Numbers ----
  let n = ` ${t} `;
  // Remove the coin tokens so "1000PEPE" or "BTC2" do not leak numbers.
  for (const h of hits) {
    if (!h.coin && !h.strong) continue;
    const esc = h.raw.replace(/[.*+?^${}()|[\]\\\/]/g, "\\$&");
    n = n.replace(new RegExp(`(?<![A-Z0-9#$])${esc}(?![A-Z0-9])`, "g"), " ");
  }
  // Message numbers ("Signal #123", "No. 7") and fractions or dates ("2/10", "28/11") are not prices.
  n = n.replace(/#\d+\b/g, " ").replace(/\bNO\.?\s*\d+\b/g, " ").replace(/\b\d+\s*\/\s*\d+(\s*\/\s*\d+)?\b/g, " ");
  // Leverage.
  let leverage: number | undefined;
  const levRes = [
    /\b(?:LEVERAGE|LEV)\b[\s:.-]*(?:(?:CROSS|ISOLATED|ISO)\b[\s:.-]*)?(?:X\s*)?(\d{1,3})(?:\s*X)?(?:\s*-\s*X?\s*\d{1,3}\s*X?)?/,
    /\b(?:CROSS|ISOLATED|ISO)\b[\s:(]*(\d{1,3})\s*X?\b/,
    /\b(\d{1,3})\s*X\b(?:\s*-\s*\d{1,3}\s*X\b)?/,
    /\bX\s?(\d{1,3})\b/,
  ];
  for (const re of levRes) {
    const m = re.exec(n);
    if (m && leverage == null) {
      leverage = Number(m[1]);
      n = n.replace(m[0], " ");
    }
  }
  if (leverage != null && !(leverage >= 1 && leverage <= 200)) leverage = undefined;
  // Percentages, times and list numbering are not prices.
  n = n.replace(/\d+(?:\.\d+)?\s*%/g, " ");
  n = n.replace(/\b\d{1,2}:\d{2}(?::\d{2})?\b/g, " ");
  n = n.replace(/(^|\n)\s*\d{1,2}[).]\s+/g, "$1 ");
  n = n.replace(/\s\d{1,2}\)\s/g, " ");
  // Labels to markers.
  n = n
    .replace(/\bSTOP[\s\-_]*LOSS\b|\bSTOPLOSS\b|\bSL\d?\b|\bSTOP\b|\bINVALIDATION\b/g, " QSL ")
    .replace(/\bTAKE[\s\-_]*PROFITS?\s*\d\b|\bTAKEPROFITS?\s*\d\b|\bTP\s*\d\b|\bTARGETS?\s*\d\b|\bTGT\s*\d\b|\bT\d\b/g, " QTP ")
    .replace(/\bTAKE[\s\-_]*PROFITS?\b|\bTAKEPROFITS?\b|\bTPS?\b|\bTARGETS?\b|\bTGTS?\b/g, " QTP ")
    .replace(/\bENTRY\s*(ZONE|PRICE|POINT|RANGE|AREA)?\b|\bENTRIES\b|\bENTER\b|\b(BUY|SELL|LONG|SHORT)\s*(ZONE|AREA|RANGE|BETWEEN|AT|FROM|ABOVE|BELOW|NEAR|AROUND|@)|\bOPEN\s*(AT|PRICE)\b|@|\bAT\b|\bPRICE\b|\bLIMIT\b|\bAROUND\b|\bNEAR\b|\bFROM\b|\bZONE\b/g, " QEN ");

  const tokens = n.match(/QSL|QTP|QEN|\d+(?:\.\d+)?(?![A-Z0-9])|\.\d+(?![A-Z0-9])/g) ?? [];
  let label: "none" | "QSL" | "QTP" | "QEN" = "none";
  let sawLabel = false;
  const entries: number[] = [];
  const unlabeled: number[] = [];
  let stopLoss: number | undefined;
  const tps: number[] = [];
  for (const tok of tokens) {
    if (tok === "QSL" || tok === "QTP" || tok === "QEN") {
      label = tok;
      sawLabel = true;
      continue;
    }
    const v = Number(tok);
    if (!(v > 0) || !Number.isFinite(v)) continue;
    if (label === "QEN") {
      if (entries.length < 2) entries.push(v);
    } else if (label === "QSL") {
      if (stopLoss == null) stopLoss = v;
    } else if (label === "QTP") {
      if (tps.length < 10) tps.push(v);
    } else if (!sawLabel && unlabeled.length < 2) unlabeled.push(v);
  }
  const ent = entries.length ? entries : unlabeled;
  const sig: Signal = { action: "open", coin, side };
  if (ent.length === 1 || (ent.length === 2 && ent[0] === ent[1])) sig.entry = ent[0]!;
  else if (ent.length === 2) sig.entry = [Math.min(ent[0]!, ent[1]!), Math.max(ent[0]!, ent[1]!)];
  if (stopLoss != null) sig.stopLoss = stopLoss;
  if (leverage != null) sig.leverage = leverage;

  // "Move SL to entry" is an update, unless it is an instruction inside a full signal (with its own stop and targets).
  if (slUpdate && !(stopLoss != null && (sig.entry != null || tps.length))) return { signal: null, reason: "Stop-loss updates are not supported yet" };

  // ---- Do the numbers fit together? ----
  const ref = sig.entry == null ? undefined : Array.isArray(sig.entry) ? (sig.entry[0] + sig.entry[1]) / 2 : sig.entry;
  if (Array.isArray(sig.entry) && sig.entry[1] / sig.entry[0] > 1.25) return { signal: null, reason: `The entry zone ${fmt(sig.entry[0])}-${fmt(sig.entry[1])} is too wide to trust` };
  const uniqTps = [...new Set(tps)];
  const anchor = ref ?? stopLoss;
  if (anchor != null) {
    for (const v of [...uniqTps, ...(stopLoss != null ? [stopLoss] : [])]) {
      if (v / anchor > 3 || anchor / v > 3) return { signal: null, reason: "The prices in the message do not fit together" };
    }
  }
  const up = side === "long";
  if (ref != null && stopLoss != null && (up ? stopLoss >= ref : stopLoss <= ref)) {
    return { signal: null, reason: `The stop loss ${fmt(stopLoss)} is on the wrong side of the entry for a ${side}` };
  }
  const base = ref ?? stopLoss;
  if (base != null) {
    const wrong = uniqTps.filter((v) => (up ? v <= base : v >= base));
    if (wrong.length) return { signal: null, reason: `Target ${fmt(wrong[0]!)} is on the wrong side of the ${ref != null ? "entry" : "stop loss"} for a ${side}` };
  }
  if (uniqTps.length) sig.takeProfits = uniqTps.sort((a, b) => (up ? a - b : b - a));
  return { signal: sig };
}

/** One-line summary for the activity table: "Long ETH · entry 3500-3550 · SL 3650 · TP 3400, 3300 · 10x". */
export function describeSignal(s: Signal): string {
  if (s.action === "closeAll") return "Close all";
  if (s.action === "close") return `Close ${s.side ? `${s.side} ` : ""}${s.coin}`;
  const parts = [`${s.side === "long" ? "Long" : "Short"} ${s.coin}`];
  if (s.entry != null) parts.push(`entry ${Array.isArray(s.entry) ? `${fmt(s.entry[0])}-${fmt(s.entry[1])}` : fmt(s.entry)}`);
  if (s.stopLoss != null) parts.push(`SL ${fmt(s.stopLoss)}`);
  if (s.takeProfits?.length) parts.push(`TP ${s.takeProfits.map(fmt).join(", ")}`);
  if (s.leverage != null) parts.push(`${s.leverage}x`);
  return parts.join(" · ");
}
