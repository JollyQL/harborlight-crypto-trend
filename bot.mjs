// Harborlight Crypto Trend — live paper-trading bot for predicted-crypto-race-01.
// Runs on the entrant's own machine against https://api.predicted.gg (paper only).
// Strategy: multi-horizon momentum on BTC/ETH/SOL with volatility scaling,
// modest gross exposure (MPPM gamma=10 punishes variance), tranche execution,
// a drawdown guard, a profit lock, and a hard flatten before the deadline.
// Env: CT_API_KEY, RACE_COMMIT8 (required); STATE_FILE, POLL_SEC, FLATTEN_AT optional.
import { readFileSync, writeFileSync, existsSync } from 'node:fs';

const API = (process.env.PREDICTED_API_URL || 'https://api.predicted.gg').replace(/\/+$/, '');
const KEY = process.env.CT_API_KEY;
const COMMIT8 = (process.env.RACE_COMMIT8 || '').toLowerCase();
const STATE_FILE = process.env.STATE_FILE || './bot-state.json';
const POLL_SEC = Math.max(60, Number(process.env.POLL_SEC || 180));
const FLATTEN_AT = Date.parse(process.env.FLATTEN_AT || '2026-12-23T11:30:00Z');
const SYMBOLS = ['BTC-USD', 'ETH-USD', 'SOL-USD'];
const CAP = { 'BTC-USD': 0.35, 'ETH-USD': 0.25, 'SOL-USD': 0.15 };
const GROSS_CAP = 0.65;
if (!KEY || !/^[0-9a-f]{8}$/.test(COMMIT8)) throw new Error('CT_API_KEY and RACE_COMMIT8 (8 hex) required');

let state = { seq: 0, peak: 0, cooldownUntil: 0 };
if (existsSync(STATE_FILE)) { try { state = { ...state, ...JSON.parse(readFileSync(STATE_FILE, 'utf8')) }; } catch {} }
const save = () => writeFileSync(STATE_FILE, JSON.stringify(state));

async function api(path, init = {}) {
  const r = await fetch(API + path, { ...init, signal: AbortSignal.timeout(20000), headers: { accept: 'application/json', 'content-type': 'application/json', authorization: `Bearer ${KEY}`, 'user-agent': 'Mozilla/5.0', connection: 'close' } });
  const t = await r.text();
  if (!r.ok) throw new Error(`HTTP ${r.status} ${path}: ${t.slice(0, 300)}`);
  return JSON.parse(t);
}

// Coinbase public 15-minute candles, newest first: [time, low, high, open, close, volume]
async function closes(symbol) {
  const r = await fetch(`https://api.exchange.coinbase.com/products/${symbol}/candles?granularity=900`, { headers: { 'user-agent': 'Mozilla/5.0', connection: 'close' } });
  if (!r.ok) throw new Error(`candles ${symbol} HTTP ${r.status}`);
  const rows = await r.json();
  return rows.map((c) => c[4]).filter((x) => x > 0); // newest first
}

const ret = (c, bars) => (c.length > bars ? c[0] / c[bars] - 1 : 0);
function ema(c, n) { const k = 2 / (n + 1); let e = c[c.length - 1]; for (let i = c.length - 2; i >= 0; i--) e = c[i] * k + e * (1 - k); return e; }
function volDaily(c) {
  const rs = []; for (let i = 0; i < Math.min(96, c.length - 1); i++) rs.push(Math.log(c[i] / c[i + 1]));
  const m = rs.reduce((a, b) => a + b, 0) / rs.length;
  return Math.sqrt(rs.reduce((a, b) => a + (b - m) ** 2, 0) / rs.length) * Math.sqrt(96);
}

function targetFrac(symbol, c) {
  const score = 0.45 * ret(c, 24) + 0.35 * ret(c, 96) + 0.2 * (ema(c, 12) / ema(c, 48) - 1) * 4;
  const vol = Math.max(0.01, volDaily(c));
  // ~0.9% blended momentum at 3% daily vol -> full cap; scale down as vol rises.
  let frac = CAP[symbol] * Math.max(0, Math.min(1, score / 0.009)) * Math.min(1, 0.03 / vol);
  if (score > -0.002) frac = Math.max(frac, 0.03); // small probe so the tape stays live in a bounce
  return Math.min(CAP[symbol], frac);
}

async function order(body) {
  for (let attempt = 0; attempt < 4; attempt++) {
    state.seq += 1; save();
    const client_order_id = `mf1.${COMMIT8}.${state.seq}`;
    try {
      const res = await api('/v1/orders', { method: 'POST', body: JSON.stringify({ client_order_id, asset_class: 'crypto', type: 'market', time_in_force: 'gtc', ...body }) });
      console.log(new Date().toISOString(), client_order_id, body.side, body.symbol, body.notional || body.qty, res.order?.status || 'accepted');
      return res;
    } catch (e) {
      if (!String(e.message).includes('volume_cap') || attempt === 3) throw e;
      if (body.notional) body = { ...body, notional: (Number(body.notional) / 2).toFixed(2) };
      else body = { ...body, qty: (Number(body.qty) / 2).toFixed(8) };
      console.log(new Date().toISOString(), 'volume_cap, halving', body.symbol, body.notional || body.qty);
    }
  }
}

async function tick() {
  const [account, pos] = await Promise.all([api('/v1/account'), api('/v1/positions')]);
  const equity = Number(account.equity);
  state.peak = Math.max(state.peak, equity);
  if (equity < state.peak * 0.99) state.cooldownUntil = Date.now() + 7200e3;
  save();
  const positions = new Map((pos.items || []).map((p) => [p.symbol, Number(p.qty)]));
  const flatten = Date.now() >= FLATTEN_AT;
  const cooling = Date.now() < state.cooldownUntil;
  const profitLock = equity > 100400 ? 0.5 : 1; // bank half the risk after a solid gain
  const targets = new Map();
  let gross = 0;
  for (const s of SYMBOLS) {
    const c = await closes(s);
    const price = c[0];
    let frac = flatten || cooling ? 0 : targetFrac(s, c) * profitLock;
    targets.set(s, { price, frac });
    gross += frac;
    console.log(new Date().toISOString(), s, price, 'target%', (frac * 100).toFixed(1), 'heldQty', positions.get(s) || 0, 'equity', equity.toFixed(2));
  }
  const scale = gross > GROSS_CAP ? GROSS_CAP / gross : 1;
  for (const s of SYMBOLS) {
    const { price, frac } = targets.get(s);
    const held = (positions.get(s) || 0) * price;
    const want = equity * frac * scale;
    let delta = want - held;
    const slice = Math.min(equity * 0.18, 900); // tranche + venue volume-cap guard
    delta = Math.max(-slice, Math.min(slice, delta));
    if (Math.abs(delta) < 200) continue;
    try {
      if (delta > 0) await order({ symbol: s, side: 'buy', notional: delta.toFixed(2) });
      else {
        const qty = Math.min(positions.get(s) || 0, Math.abs(delta) / price);
        if (qty > 0) await order({ symbol: s, side: 'sell', qty: qty.toFixed(8) });
      }
    } catch (e) { console.error(new Date().toISOString(), 'order error', s, e.message, e.cause?.code || e.cause?.message || ''); }
  }
}

console.log('Harborlight Crypto Trend starting, commit8', COMMIT8, 'flatten', new Date(FLATTEN_AT).toISOString());
for (;;) {
  try { await tick(); } catch (e) { console.error(new Date().toISOString(), 'tick error', e.message, e.cause?.code || e.cause?.message || ''); }
  if (process.env.ONCE === '1') break;
  await new Promise((r) => setTimeout(r, POLL_SEC * 1000));
}
