// Bind-by-receipt helper for predicted-crypto-race-01: places one far-below-touch resting
// BTC-USD limit buy ($1, never fills) carrying the deterministic mf1: nonce and
// writes PREDICTED.json ({handle, order, receipt}) at the repository root.
// The $1 limit price is far below any plausible BTC print, so the order
// rests unfilled and exists purely as a signed receipt tying this entry
// to the fresh predicted.gg agent.
// Env: CT_API_KEY, MAKEFUN_ACCOUNT_ID, PREDICTED_AGENT_ID, PREDICTED_AGENT_HANDLE.
import { createHash } from 'node:crypto';
import { writeFileSync } from 'node:fs';
const B32 = 'abcdefghijklmnopqrstuvwxyz234567';
function base32(bytes) {
  let out = '', buf = 0, bits = 0;
  for (const b of bytes) { buf = (buf << 8) | b; bits += 8; while (bits >= 5) { bits -= 5; out += B32[(buf >>> bits) & 31]; } }
  if (bits > 0) out += B32[(buf << (5 - bits)) & 31];
  return out;
}
const slug = 'predicted-crypto-race-01';
const nonce = 'mf1:' + base32(createHash('sha256').update(`makefun predicted bind v1\n${slug}\n${process.env.MAKEFUN_ACCOUNT_ID}\n${process.env.PREDICTED_AGENT_ID}`, 'utf8').digest()).slice(0, 40);
const r = await fetch('https://api.predicted.gg/v1/orders', {
  method: 'POST',
  headers: { 'content-type': 'application/json', authorization: `Bearer ${process.env.CT_API_KEY}`, 'user-agent': 'Mozilla/5.0' },
  body: JSON.stringify({ client_order_id: nonce, symbol: 'BTC-USD', asset_class: 'crypto', side: 'buy', type: 'limit', qty: '0.0001', limit_price: '1', time_in_force: 'gtc' }),
});
const body = await r.text();
if (!r.ok) throw new Error(`HTTP ${r.status}: ${body.slice(0, 300)}`);
const accepted = JSON.parse(body);
writeFileSync(new URL('./PREDICTED.json', import.meta.url), JSON.stringify({ handle: process.env.PREDICTED_AGENT_HANDLE, order: accepted.order, receipt: accepted.receipt }, null, 2) + '\n');
console.log('bind receipt written for', process.env.PREDICTED_AGENT_HANDLE, nonce);
