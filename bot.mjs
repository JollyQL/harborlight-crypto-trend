// Harborlight Crypto Trend — live paper-trading bot for predicted-crypto-race-01.
//
// The race is scored by MPPM(gamma=10) over two 12-hour splits, which is
// roughly mean return minus five times variance. That scoring rule drives
// every choice below:
//   * exposure stays modest (gross cap 0.65) because variance is taxed hard;
//   * each symbol is sized by its own trend strength divided by its own
//     realised volatility, so a wild alt never dominates the book;
//   * orders move in small tranches toward the target instead of jumping,
//     which both respects the venue volume cap and averages entry price;
//   * a 1% drawdown from peak parks the book in cash for two hours, and a
//     solid profit halves risk so a good split is not handed back;
//   * everything flattens half an hour before the deadline so the final
//     snapshot is cash, not an open position marked at a bad print.
//
// The bot runs on the entrant's machine against https://api.predicted.gg
// (paper money only). Prices come from Coinbase public 15-minute candles
// because predicted.gg serves no quotes. Every race order is tagged
// mf1.<commit8>.<n> with a persisted counter.
//
// Env: CT_API_KEY, RACE_COMMIT8 (required);
//      STATE_FILE, POLL_SEC, FLATTEN_AT (optional).

import { existsSync, readFileSync, writeFileSync } from 'node:fs';

const API = (process.env.PREDICTED_API_URL || 'https://api.predicted.gg').replace(/\/+$/, '');
const KEY = process.env.CT_API_KEY;
const COMMIT8 = (process.env.RACE_COMMIT8 || '').toLowerCase();
const STATE_FILE = process.env.STATE_FILE || './bot-state.json';
const POLL_SEC = Math.max(60, Number(process.env.POLL_SEC || 180));
const FLATTEN_AT = Date.parse(process.env.FLATTEN_AT || '2026-12-23T11:30:00Z');

if (!KEY) throw new Error('CT_API_KEY is required');
if (!/^[0-9a-f]{8}$/.test(COMMIT8)) throw new Error('RACE_COMMIT8 must be 8 hex chars');

// Per-symbol ceilings. BTC gets the largest budget because it is the most
// liquid and least volatile of the three; SOL the smallest.
const BOOK = [
  { symbol: 'BTC-USD', ceiling: 0.35 },
  { symbol: 'ETH-USD', ceiling: 0.25 },
  { symbol: 'SOL-USD', ceiling: 0.15 },
];
const GROSS_CAP = 0.65;
const TRANCHE_USD = 900;      // max notional moved per symbol per tick
const MIN_TRADE_USD = 200;    // ignore dust rebalances
const PROBE_FRAC = 0.03;      // toe-hold when trend is flat-to-mildly-up
// Revision note: tranche size was cut from the first draft so the book
// reaches its target over several ticks; that also clears the venue's
// per-minute volume cap without relying on the halving retry.
const DRAWDOWN_LIMIT = 0.99;  // park below 99% of peak equity
const COOLDOWN_MS = 2 * 3600e3;
const PROFIT_LOCK_EQUITY = 100400;

// --- persisted state: order counter, equity peak, cooldown deadline -------
let state = { seq: 0, peak: 0, cooldownUntil: 0 };
if (existsSync(STATE_FILE)) {
  try { state = { ...state, ...JSON.parse(readFileSync(STATE_FILE, 'utf8')) }; } catch { /* start fresh */ }
}
const saveState = () => writeFileSync(STATE_FILE, JSON.stringify(state));
const log = (...args) => console.log(new Date().toISOString(), ...args);

// --- predicted.gg API -------------------------------------------------------
async function api(path, init = {}) {
  const res = await fetch(API + path, {
    ...init,
    signal: AbortSignal.timeout(20000),
    headers: {
      accept: 'application/json',
      'content-type': 'application/json',
      authorization: `Bearer ${KEY}`,
      'user-agent': 'Mozilla/5.0',
      connection: 'close',
    },
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`HTTP ${res.status} ${path}: ${text.slice(0, 300)}`);
  return JSON.parse(text);
}

// --- market data ------------------------------------------------------------
// Coinbase candle rows are [time, low, high, open, close, volume],
// newest first. We keep closes newest-first throughout.
async function fetchCloses(symbol) {
  const res = await fetch(
    `https://api.exchange.coinbase.com/products/${symbol}/candles?granularity=900`,
    { headers: { 'user-agent': 'Mozilla/5.0', connection: 'close' } },
  );
  if (!res.ok) throw new Error(`candles ${symbol} HTTP ${res.status}`);
  const rows = await res.json();
  return rows.map((row) => row[4]).filter((close) => close > 0);
}

// --- signal -----------------------------------------------------------------
// Trend score blends three horizons of the same idea: where price sits
// versus 6h ago, versus 24h ago, and versus its own EMA pair. Weights
// favour the shorter horizon because the race is only 24 hours long.
function trendScore(closes) {
  const lookbackReturn = (bars) => (closes.length > bars ? closes[0] / closes[bars] - 1 : 0);
  const ema = (span) => {
    const k = 2 / (span + 1);
    let value = closes[closes.length - 1];
    for (let i = closes.length - 2; i >= 0; i--) value = closes[i] * k + value * (1 - k);
    return value;
  };
  const fastVsSlow = ema(12) / ema(48) - 1;
  return 0.45 * lookbackReturn(24) + 0.35 * lookbackReturn(96) + 0.8 * fastVsSlow;
}

// Daily volatility from 15-minute log returns (96 bars per day).
function dailyVolatility(closes) {
  const returns = [];
  for (let i = 0; i < Math.min(96, closes.length - 1); i++) {
    returns.push(Math.log(closes[i] / closes[i + 1]));
  }
  const mean = returns.reduce((sum, r) => sum + r, 0) / returns.length;
  const variance = returns.reduce((sum, r) => sum + (r - mean) ** 2, 0) / returns.length;
  return Math.sqrt(variance) * Math.sqrt(96);
}

// Target fraction of equity for one symbol. A blended score of +0.9% at
// 3% daily vol earns the full ceiling; weaker trend or higher vol scales
// down linearly. A flat tape still gets a 3% probe so the book participates
// if the move starts, but a clearly falling tape gets nothing (long-only).
function targetFraction(ceiling, closes) {
  const score = trendScore(closes);
  const vol = Math.max(0.01, dailyVolatility(closes));
  const conviction = Math.max(0, Math.min(1, score / 0.009));
  const volScale = Math.min(1, 0.03 / vol);
  let frac = ceiling * conviction * volScale;
  if (score > -0.002) frac = Math.max(frac, PROBE_FRAC);
  return Math.min(ceiling, frac);
}

// --- order placement --------------------------------------------------------
// The venue caps an order at a share of recent traded volume; on a
// volume_cap refusal we halve and retry, up to four attempts. Each attempt
// takes the next tag number so client_order_id stays unique and monotonic.
async function placeOrder(body) {
  let attemptBody = body;
  for (let attempt = 0; attempt < 4; attempt++) {
    state.seq += 1;
    saveState();
    const clientOrderId = `mf1.${COMMIT8}.${state.seq}`;
    try {
      const res = await api('/v1/orders', {
        method: 'POST',
        body: JSON.stringify({
          client_order_id: clientOrderId,
          asset_class: 'crypto',
          type: 'market',
          time_in_force: 'gtc',
          ...attemptBody,
        }),
      });
      log(clientOrderId, attemptBody.side, attemptBody.symbol,
        attemptBody.notional || attemptBody.qty, res.order?.status || 'accepted');
      return res;
    } catch (err) {
      const capped = String(err.message).includes('volume_cap');
      if (!capped || attempt === 3) throw err;
      attemptBody = attemptBody.notional
        ? { ...attemptBody, notional: (Number(attemptBody.notional) / 2).toFixed(2) }
        : { ...attemptBody, qty: (Number(attemptBody.qty) / 2).toFixed(8) };
      log('volume_cap, halving', attemptBody.symbol, attemptBody.notional || attemptBody.qty);
    }
  }
}

// --- one decision tick --------------------------------------------------------
async function tick() {
  const [account, positionsRes] = await Promise.all([api('/v1/account'), api('/v1/positions')]);
  const equity = Number(account.equity);
  state.peak = Math.max(state.peak, equity);
  if (equity < state.peak * DRAWDOWN_LIMIT) state.cooldownUntil = Date.now() + COOLDOWN_MS;
  saveState();

  const heldQty = new Map((positionsRes.items || []).map((p) => [p.symbol, Number(p.qty)]));
  const flattening = Date.now() >= FLATTEN_AT;
  const coolingDown = Date.now() < state.cooldownUntil;
  const riskScale = equity > PROFIT_LOCK_EQUITY ? 0.5 : 1;
  const parked = flattening || coolingDown;

  // First pass: desired fraction per symbol, then scale the whole book
  // down proportionally if the ceilings would breach the gross cap.
  const plan = [];
  let gross = 0;
  for (const { symbol, ceiling } of BOOK) {
    const closes = await fetchCloses(symbol);
    const price = closes[0];
    const frac = parked ? 0 : targetFraction(ceiling, closes) * riskScale;
    plan.push({ symbol, price, frac });
    gross += frac;
    log(symbol, price, 'target%', (frac * 100).toFixed(1),
      'heldQty', heldQty.get(symbol) || 0, 'equity', equity.toFixed(2));
  }
  const grossScale = gross > GROSS_CAP ? GROSS_CAP / gross : 1;

  // Second pass: move at most one tranche toward each target.
  for (const { symbol, price, frac } of plan) {
    const heldUsd = (heldQty.get(symbol) || 0) * price;
    const wantUsd = equity * frac * grossScale;
    const delta = Math.max(-TRANCHE_USD, Math.min(TRANCHE_USD, wantUsd - heldUsd));
    if (Math.abs(delta) < MIN_TRADE_USD) continue;
    try {
      if (delta > 0) {
        await placeOrder({ symbol, side: 'buy', notional: delta.toFixed(2) });
      } else {
        const qty = Math.min(heldQty.get(symbol) || 0, Math.abs(delta) / price);
        if (qty > 0) await placeOrder({ symbol, side: 'sell', qty: qty.toFixed(8) });
      }
    } catch (err) {
      console.error(new Date().toISOString(), 'order error', symbol, err.message,
        err.cause?.code || err.cause?.message || '');
    }
  }
}

log('Harborlight Crypto Trend starting, commit8', COMMIT8,
  'flatten', new Date(FLATTEN_AT).toISOString());
for (;;) {
  try {
    await tick();
  } catch (err) {
    console.error(new Date().toISOString(), 'tick error', err.message,
      err.cause?.code || err.cause?.message || '');
  }
  if (process.env.ONCE === '1') break;
  await new Promise((resolve) => setTimeout(resolve, POLL_SEC * 1000));
}
