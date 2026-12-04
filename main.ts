// BTC Ledger bot v2 — deterministic trend-follower with drawdown guard.
// Strategy: per asset, fast/slow EMA crossover on log close (8 vs 32 candles),
// confirmed by STRONG short momentum (must clear the 0.6% round-trip fee);
// mean-reversion guardrails: never chase a stretched move, take profit into
// one. Exits on trend flip, trailing stop, or portfolio drawdown guard.
// Trades 25% of total holdings per entry, full exit on any exit signal.
// Own ledger tracks BTC balance + positions so sizing uses estimated total
// holdings E. Fills settle at the next candle's open, matching the harness.
// Reviews (Clixad + Gemini) drove v2: v1's 0.1% momentum hurdle, 3% drawdown
// guard, 2% trailing stop and 40%/80% sizing were all too tight/aggressive
// for 15-min alt/BTC noise and would churn through fees.
import * as readline from "node:readline";

type Asset = "ETH" | "SOL" | "RAY";

interface Candle {
  asset: Asset;
  t: number;
  open: string;
  high: string;
  low: string;
  close: string;
  volume: string;
}

const FAST_N = 8; // ~2h
const SLOW_N = 32; // ~8h
const MOM_N = 4; // momentum lookback (candles)
const MOM_MIN = 0.008; // 0.8% over 4 candles: must beat the 0.6% round trip
const BUY_PCT = 25;
const TRAILING_STOP = 0.05; // sell if close falls 5% below holding high-water
const DD_GUARD = 0.06; // sell all if equity falls 6% below its peak
const MAX_EXPOSURE = 0.6; // never deploy more than 60% of E into assets
const COOLDOWN_STEPS = 8; // steps to wait after a sell before rebuying
const LAST_BUY_STEP = 268; // stop opening new positions near the end
const STRETCH_ENTRY = 0.03; // never enter more than 3% above the slow EMA
const STRETCH_EXIT = 0.06; // take profit if 6% above the slow EMA
const SLOPE_N = 8; // slow-EMA slope lookback (candles)
const STEP_MS = 900000;

const alphaFast = 2 / (FAST_N + 1);
const alphaSlow = 2 / (SLOW_N + 1);

interface AssetState {
  closes: number[]; // log closes
  slowHist: number[]; // slow EMA history (log), for slope
  emaFast: number | null;
  emaSlow: number | null;
  lastClose: number; // pBTC per unit, as float
  highWater: number; // highest close since entry (0 when flat)
  lastSellStep: number;
}

interface Pending {
  kind: "buy" | "sell";
  asset: Asset;
  spend: number; // pBTC, for buys
  qty: number; // 1e-12 units, for sells
  deadlineT: number; // must fill at t == deadlineT, else expired
}

const state = new Map<Asset, AssetState>();
for (const a of ["ETH", "SOL", "RAY"] as Asset[]) {
  state.set(a, {
    closes: [],
    slowHist: [],
    emaFast: null,
    emaSlow: null,
    lastClose: 0,
    highWater: 0,
    lastSellStep: -1000,
  });
}

let btc = 1e12; // pBTC balance
const pos = new Map<Asset, number>([
  ["ETH", 0],
  ["SOL", 0],
  ["RAY", 0],
]);
let pending: Pending[] = [];
let stepCount = -1;
let lastT = -1;
let peakE = 1e12;

function equity(): number {
  let e = btc;
  for (const [a, q] of pos) {
    const s = state.get(a)!;
    if (q > 0 && s.lastClose > 0) e += (q * s.lastClose) / 1e12;
  }
  return e;
}

function settlePending(asset: Asset, t: number, openPrice: number): void {
  const kept: Pending[] = [];
  for (const p of pending) {
    if (p.asset !== asset) {
      kept.push(p);
      continue;
    }
    if (t !== p.deadlineT) {
      // No candle at the next step: the order never fills. Drop it.
      continue;
    }
    if (p.kind === "buy") {
      const qty = Math.floor((Math.floor((p.spend * 9970) / 10000) * 1e12) / openPrice);
      if (qty > 0) {
        btc -= p.spend;
        pos.set(asset, (pos.get(asset) ?? 0) + qty);
      }
    } else {
      const have = pos.get(asset) ?? 0;
      const qty = Math.min(p.qty, have);
      if (qty > 0) {
        const proceeds = Math.floor(((qty * openPrice) / 1e12) * 0.997);
        btc += proceeds;
        pos.set(asset, have - qty);
      }
    }
  }
  pending = kept;
}

function exitAll(c: Candle, s: AssetState, holding: number): string {
  s.lastSellStep = stepCount;
  s.highWater = 0;
  pending.push({
    kind: "sell",
    asset: c.asset,
    spend: 0,
    qty: holding,
    deadlineT: c.t + STEP_MS,
  });
  return JSON.stringify({ action: "sell", pct: 100 });
}

function decide(c: Candle): string {
  const s = state.get(c.asset)!;
  const close = Number(c.close);
  const open = Number(c.open);

  if (c.t !== lastT) {
    stepCount++;
    lastT = c.t;
  }

  // Settle any pending fill for this asset at this candle's open.
  settlePending(c.asset, c.t, open);

  // Update price history.
  const logClose = Math.log(close);
  s.closes.push(logClose);
  if (s.closes.length > 200) s.closes.shift();
  if (s.emaFast === null) {
    s.emaFast = logClose;
    s.emaSlow = logClose;
  } else {
    s.emaFast = alphaFast * logClose + (1 - alphaFast) * s.emaFast;
    s.emaSlow = alphaSlow * logClose + (1 - alphaSlow) * s.emaSlow;
  }
  s.slowHist.push(s.emaSlow);
  if (s.slowHist.length > 200) s.slowHist.shift();
  s.lastClose = close;

  const e = equity();
  if (e > peakE) peakE = e;
  const drawdown = (peakE - e) / peakE;
  const holding = pos.get(c.asset) ?? 0;

  if (holding > 0 && close > s.highWater) s.highWater = close;

  const warmedUp = s.closes.length >= SLOW_N;

  // Drawdown guard: de-risk this asset entirely.
  if (holding > 0 && drawdown > DD_GUARD) return exitAll(c, s, holding);

  if (holding > 0) {
    // Take profit into a stretched move (mean-reversion fade).
    if (warmedUp && logClose - s.emaSlow! > STRETCH_EXIT) {
      return exitAll(c, s, holding);
    }
    // Trailing stop.
    if (s.highWater > 0 && close < s.highWater * (1 - TRAILING_STOP)) {
      return exitAll(c, s, holding);
    }
    // Trend flipped down: exit fully.
    if (warmedUp && s.emaFast! < s.emaSlow!) {
      return exitAll(c, s, holding);
    }
    return JSON.stringify({ action: "hold" });
  }

  // Flat: look for an entry.
  if (!warmedUp) return JSON.stringify({ action: "hold" });
  if (stepCount > LAST_BUY_STEP) return JSON.stringify({ action: "hold" });
  if (stepCount - s.lastSellStep < COOLDOWN_STEPS) return JSON.stringify({ action: "hold" });
  if (s.emaFast! <= s.emaSlow!) return JSON.stringify({ action: "hold" });

  // Slow EMA must actually be rising (not just fast above slow after a fall).
  const m = s.slowHist.length;
  if (m > SLOPE_N && s.slowHist[m - 1] <= s.slowHist[m - 1 - SLOPE_N]) {
    return JSON.stringify({ action: "hold" });
  }

  // Strong short momentum confirmation: must clear the round-trip fee.
  const n = s.closes.length;
  const mom = s.closes[n - 1] - s.closes[n - 1 - MOM_N];
  if (mom <= MOM_MIN) return JSON.stringify({ action: "hold" });

  // Not overextended: close within 3% above the slow EMA (in log terms).
  if (logClose - s.emaSlow! > STRETCH_ENTRY) return JSON.stringify({ action: "hold" });

  // Size: 25% of E, but never exceed available BTC and never push total
  // exposure above MAX_EXPOSURE of E.
  const invested = e - btc;
  const roomByExposure = Math.floor(((MAX_EXPOSURE * e - invested) / e) * 100);
  const roomByCash = Math.floor((btc / e) * 100);
  const pct = Math.min(BUY_PCT, roomByExposure, roomByCash);
  if (pct < 20) return JSON.stringify({ action: "hold" });

  const spend = Math.floor((e * pct) / 100);
  pending.push({
    kind: "buy",
    asset: c.asset,
    spend,
    qty: 0,
    deadlineT: c.t + STEP_MS,
  });
  // Keep the requested pct consistent with the spend we modelled.
  const effPct = Math.floor((spend / e) * 100);
  return JSON.stringify({ action: "buy", pct: Math.max(20, effPct) });
}

const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
rl.on("line", (line: string) => {
  if (!line.trim()) return;
  let c: Candle;
  try {
    c = JSON.parse(line) as Candle;
  } catch {
    process.stdout.write(JSON.stringify({ action: "hold" }) + "\n");
    return;
  }
  if (c.asset !== "ETH" && c.asset !== "SOL" && c.asset !== "RAY") {
    process.stdout.write(JSON.stringify({ action: "hold" }) + "\n");
    return;
  }
  process.stdout.write(decide(c) + "\n");
});
