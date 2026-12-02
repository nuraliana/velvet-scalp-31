// Busy — slow-trend core + gated dip sleeve (BTC scalp race, 1-minute bars).
//
// Blind-score winner (3/3 scorers, 61.7/100 avg): the 20-trade race guardrail
// is decisive, and this config clears it in 3 of 6 cold-start 4h chunks
// (26/22/22 trades in the trending chunks) while keeping dev PnL positive.
//
// Two sleeves share one long-only CBBTC position (cash $1,000 start):
//  - Trend core: buys 50% of equity only when the medium trend is strong
//    (EMA30 above EMA120, EMA gap >= 15 bps, 30-bar return > 0, 120-bar
//    return > 50 bps). Exits on a wide 250 bps trailing stop or a 300 bps
//    hard stop from entry. 20-bar cooldown after an exit. The wide trail
//    survives the 50-80 bps pullbacks of a grind-up; the strong entry
//    filter keeps it out of flat chop, where fast trend signals whipsaw.
//  - Dip sleeve: $120 lots (up to 7) bought on a >= 25 bps dip below the
//    20-bar high, only while the 120-bar return is >= 0 (no dip-buying into
//    a downtrend). Each lot exits at +25 bps, -60 bps, or after 60 bars.
//    Lots are sized above the $100 minimum notional so a stopped lot stays
//    sellable. Buys decided in one reply reserve cash/room against each
//    other, so a core buy can never starve a dip buy into a rejection.
// Deterministic: float64 EMAs on closes only; integer (BigInt) money math;
// no clock, no randomness, no environment reads.

import { runBars, type BarsState, type Batch, type OrderInput } from './vendor/makefun-bars.ts';

const SYMBOL = 'CBBTC';
const MIN_NOTIONAL = 100_000_000n; // $100 in micro-USDC
const MAX_SLIP_BPS = 200;

// --- trend core ---
const CORE_BPS = 5000n; // 50% of equity
const EMA_FAST = 30;
const EMA_SLOW = 120;
const MOM_SHORT = 30;
const MOM_LONG = 120;
const MOM_SHORT_MIN_BPS = 0n;
const MOM_LONG_MIN_BPS = 50n;
const EMA_GAP_MIN_BPS = 15; // float bps
const TRAIL_BPS = 250n;
const HARD_STOP_BPS = 300n;
const COOLDOWN_BARS = 20;
const WARMUP_BARS = 120;

// --- dip sleeve ---
const DIP_SIZE = 120_000_000n; // $120
const DIP_THRESH_BPS = 25n; // dip below the 20-bar high
const DIP_TP_BPS = 25n;
const DIP_STOP_BPS = 60n;
const DIP_HOLD_BARS = 60;
const DIP_MAX_LOTS = 7;
const DIP_GATE_BPS = 0n; // 120-bar return must be >= this
const DIP_GATE_K = 120;
const DIP_HIGH_BARS = 20;

interface Lot {
  qty: bigint;
  entry: bigint; // fill price, price_scale 5
  tag: 'trend' | 'dip';
  bar: number; // fill bar
}

const closes: number[] = [];
let emaFast: number | null = null;
let emaSlow: number | null = null;
let trendPeak = 0n;
let coolUntil = -1;
const lots: Lot[] = [];

function ema(prev: number | null, price: number, n: number): number {
  const a = 2 / (n + 1);
  return prev === null ? price : prev + a * (price - prev);
}

/** Return over the last k bars in bps (BigInt), or null when too few bars. */
function retBps(k: number): bigint | null {
  if (closes.length <= k) return null;
  const now = BigInt(closes[closes.length - 1]);
  const old = BigInt(closes[closes.length - 1 - k]);
  return ((now - old) * 10000n) / old;
}

function trendQty(): bigint {
  let q = 0n;
  for (const l of lots) if (l.tag === 'trend') q += l.qty;
  return q;
}

function dipLots(): Lot[] {
  return lots.filter((l) => l.tag === 'dip');
}

await runBars({
  onBatch(state: BarsState, batch: Batch) {
    if (state.warmingUp) return [];
    const close = state.close(SYMBOL);
    if (close === null) return [];

    // Fold this batch's fills into the lot book (exact quantities/prices).
    for (const f of batch.fills) {
      if (f.symbol !== SYMBOL) continue;
      if (f.status !== 'filled') continue;
      if (f.side === 'buy') {
        const tag: Lot['tag'] = f.client_id.startsWith('d') ? 'dip' : 'trend';
        lots.push({ qty: BigInt(f.qty), entry: BigInt(f.price), tag, bar: f.fill_bar });
        // Seed the trend peak from the actual fill price, not the decide-time
        // close: the trail must measure from what was really paid.
        if (tag === 'trend' && BigInt(f.price) > trendPeak) trendPeak = BigInt(f.price);
      } else {
        const tag: Lot['tag'] = f.client_id.startsWith('sd') ? 'dip' : 'trend';
        let rem = BigInt(f.qty);
        for (let i = 0; i < lots.length && rem > 0n; i++) {
          if (lots[i].tag !== tag) continue;
          const take = rem < lots[i].qty ? rem : lots[i].qty;
          lots[i].qty -= take;
          rem -= take;
          if (lots[i].qty === 0n) {
            lots.splice(i, 1);
            i--;
          }
        }
      }
    }

    closes.push(Number(close));
    emaFast = ema(emaFast, Number(close), EMA_FAST);
    emaSlow = ema(emaSlow, Number(close), EMA_SLOW);
    const seq = state.seq;
    const orders: OrderInput[] = [];
    const warm = closes.length >= WARMUP_BARS;
    let spendPlanned = 0n; // notionals already committed in this reply

    // --- dip lot exits (FIFO) ---
    let sellN = 0;
    for (const lot of [...dipLots()]) {
      const gain = ((close - lot.entry) * 10000n) / lot.entry;
      const held = seq - lot.bar;
      if (gain >= DIP_TP_BPS || gain <= -DIP_STOP_BPS || held >= DIP_HOLD_BARS) {
        const value = state.value(SYMBOL, lot.qty, close);
        if (value >= MIN_NOTIONAL) {
          orders.push({ side: 'sell', symbol: SYMBOL, qty: lot.qty, max_slippage_bps: MAX_SLIP_BPS, client_id: `sd${seq}-${sellN++}` });
        }
      }
    }

    // --- trend exit: wide trailing stop / hard stop only (no EMA cross exit) ---
    const tq = trendQty();
    if (tq > 0n) {
      if (close > trendPeak) trendPeak = close;
      const entry = lots.find((l) => l.tag === 'trend')!.entry;
      const trailHit = ((trendPeak - close) * 10000n) / trendPeak >= TRAIL_BPS;
      const hardHit = ((entry - close) * 10000n) / entry >= HARD_STOP_BPS;
      if (trailHit || hardHit) {
        orders.push({ side: 'sell', symbol: SYMBOL, qty: tq, max_slippage_bps: MAX_SLIP_BPS, client_id: `st${seq}` });
        trendPeak = 0n;
        coolUntil = seq + COOLDOWN_BARS;
      }
    }

    // --- trend entry: strong medium trend only ---
    const rShort = retBps(MOM_SHORT);
    const rLong = retBps(MOM_LONG);
    if (
      tq === 0n && warm && seq >= coolUntil &&
      emaFast !== null && emaSlow !== null && emaFast > emaSlow &&
      ((emaFast - emaSlow) / emaSlow) * 10000 >= EMA_GAP_MIN_BPS &&
      rShort !== null && rShort > MOM_SHORT_MIN_BPS &&
      rLong !== null && rLong > MOM_LONG_MIN_BPS
    ) {
      const bySize = (CORE_BPS * state.equity) / 10000n;
      const room = state.weightRoom(SYMBOL);
      let notional = bySize < room ? bySize : room;
      const cashLeft = state.cash - spendPlanned;
      if (notional > cashLeft) notional = cashLeft;
      if (notional >= MIN_NOTIONAL) {
        orders.push({ side: 'buy', symbol: SYMBOL, notional_quote_units: notional, max_slippage_bps: MAX_SLIP_BPS, client_id: `t${seq}` });
        spendPlanned += notional;
        trendPeak = close;
      }
    }

    // --- dip entry: dip below the 20-bar high, only in a non-down medium trend ---
    if (warm) {
      const rGate = retBps(DIP_GATE_K);
      const dips = dipLots();
      if (rGate !== null && rGate >= DIP_GATE_BPS && dips.length < DIP_MAX_LOTS) {
        let hi = 0;
        for (let i = closes.length - DIP_HIGH_BARS; i < closes.length; i++) {
          if (i >= 0 && closes[i] > hi) hi = closes[i];
        }
        const hiB = BigInt(hi);
        const dip = ((hiB - close) * 10000n) / hiB;
        if (dip >= DIP_THRESH_BPS) {
          const room = state.weightRoom(SYMBOL) - spendPlanned;
          let notional = DIP_SIZE < room ? DIP_SIZE : room;
          const cashLeft = state.cash - spendPlanned;
          if (notional > cashLeft) notional = cashLeft;
          if (notional >= MIN_NOTIONAL) {
            orders.push({ side: 'buy', symbol: SYMBOL, notional_quote_units: notional, max_slippage_bps: MAX_SLIP_BPS, client_id: `d${seq}` });
            spendPlanned += notional;
          }
        }
      }
    }

    return orders;
  },
});
