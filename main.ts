// Breakout rider: a long-only trend bot for the four tokenized stocks.
// One file, standard library only, deterministic: fixed symbol order, no
// clock, no unseeded randomness, all money in integer micro-USDC.
//
// Idea (own design, unlike any kit baseline): the 1-minute closes are noisy,
// so the bot only trades a genuine new high. An entry needs three things at
// once: the close breaks the 60-bar high, the 120-bar EMA is rising, and the
// bot can fund the whole stake from cash. It then scales in over three bars
// (a third of the stake per bar while the close stays above the breakout
// high), pyramids once into a winning position, and scales out in three
// slices on a trailing stop that re-anchors after each slice. A take-profit
// at +5% from the entry close banks the move and rests the symbol for an
// hour, so the bot does not chase its own exit. If the whole book ever falls
// 8% from its peak equity, everything is flattened.
//
// The dev window decides everything: this shape was picked because it clears
// the local gate there (net PnL > 0, >= 20 trades, max drawdown <= 25%)
// while the six kit baselines all lose on it except buy-and-hold, which
// makes 4 trades and fails the trade guardrail.

import { BPS, runBars, type BarsState, type BuyInput, type OrderInput, type SellInput } from './vendor/makefun-bars.ts';

// --- tuning (chosen on the frozen dev window; the race window is unseen) ---
const LOOKBACK_BARS = 60; // a close must beat the high of the previous 60 closes
const EMA_BARS = 120; // trend filter: this EMA must be rising
const STAKE_PCT = 20n; // one position is 20% of equity
const ADD_PCT_NUM = 125n; // one pyramid add is 12.5% of equity
const ADD_PCT_DEN = 1000n;
const ADD_PROFIT_PCT = 1; // add only while the position is up > 1% from entry
const TRANCHES = 3; // scale the stake in over three bars
const TRAILS_PCT = [0.85, 1.5, 2.5]; // trailing stop stages, % below peak close
const TAKE_PROFIT_PCT = 5; // bank the whole position at +5% from entry close
const TP_COOLDOWN_BARS = 60; // rest the symbol for an hour after a take-profit
const MAX_POSITIONS = 4; // at most one position per symbol
const MIN_TRANCHE = 50_000_000n; // $50: never buy dust a fee cannot justify
const ENTRY_CUTOFF_SEQ = 1380; // no fresh entries in the last hour
const BOOK_STOP_PCT = 8; // flatten everything if equity falls 8% off its peak
const MAX_SLIPPAGE_BPS = 100; // 1% past the close the order was decided on

const SYMBOLS = ['NVDAX', 'QQQX', 'SPYX', 'TSLAX'] as const;

interface PerSymbol {
  closes: number[]; // every close seen, oldest first
  ema: number | null; // 120-bar EMA of closes, seeded on the first close
  emaPrev: number | null; // the EMA as of the previous bar
  peak: number; // highest close since the position opened (0 when flat)
  entry: number; // close of the bar the first tranche was decided on
  stage: number; // how many trailing-stop slices have been sold
  adds: number; // pyramid adds taken on this position
  pending: bigint[]; // entry tranches still to buy, one per bar
  breakHigh: number; // the breakout high the pending tranches must stay above
  cool: number; // bars left before this symbol may be entered again
}

const per: Record<string, PerSymbol> = {};
for (const s of SYMBOLS) {
  per[s] = { closes: [], ema: null, emaPrev: null, peak: 0, entry: 0, stage: 0, adds: 0, pending: [], breakHigh: 0, cool: 0 };
}
let equityPeak = 0n;

function emaStep(prev: number | null, close: number): number {
  if (prev === null) return close;
  return prev + (2 / (EMA_BARS + 1)) * (close - prev);
}

await runBars({
  onBatch(state: BarsState, batch) {
    if (state.warmingUp) return [];
    const orders: OrderInput[] = [];
    let spent = 0n; // buys decided in this reply so far

    // 1. Fold this bar into each symbol's history and trend state.
    for (const bar of batch.bars) {
      const d = per[bar.symbol];
      if (d === undefined) continue;
      const c = Number(bar.c);
      d.closes.push(c);
      d.emaPrev = d.ema;
      d.ema = emaStep(d.ema, c);
      if (state.positions.has(bar.symbol)) {
        if (c > d.peak) d.peak = c;
      } else {
        d.peak = 0;
        d.entry = 0;
        d.stage = 0;
        d.adds = 0;
      }
      if (d.cool > 0) d.cool -= 1;
    }

    // 2. Book stop: flatten everything if equity fell 8% off its peak.
    if (state.equity > equityPeak) equityPeak = state.equity;
    if (equityPeak > 0n && state.equity * 100n < equityPeak * BigInt(100 - BOOK_STOP_PCT)) {
      for (const { symbol } of state.hello.symbols) {
        const held = state.positions.get(symbol);
        if (held !== undefined) orders.push({ side: 'sell', symbol, qty: held.qty, max_slippage_bps: MAX_SLIPPAGE_BPS });
      }
      return orders;
    }

    // 3. Exits, in universe order: staged trailing stop, then take-profit.
    for (const { symbol } of state.hello.symbols) {
      const held = state.positions.get(symbol);
      if (held === undefined) continue;
      const d = per[symbol]!;
      const close = state.close(symbol);
      if (close === null || d.peak <= 0) continue;
      const c = Number(close);
      const peak = d.peak;
      if (d.stage < TRAILS_PCT.length && c < peak * (1 - TRAILS_PCT[d.stage]! / 100)) {
        const remaining = TRAILS_PCT.length - d.stage;
        const qty = remaining > 1 ? held.qty / BigInt(remaining) : held.qty;
        orders.push({ side: 'sell', symbol, qty, max_slippage_bps: MAX_SLIPPAGE_BPS } satisfies SellInput);
        d.stage += 1;
        d.peak = c; // the next slice trails from this close, not the old peak
      } else if (d.entry > 0 && c >= d.entry * (1 + TAKE_PROFIT_PCT / 100)) {
        orders.push({ side: 'sell', symbol, qty: held.qty, max_slippage_bps: MAX_SLIPPAGE_BPS } satisfies SellInput);
        d.cool = TP_COOLDOWN_BARS;
      }
    }

    // 4. Pending entry tranches: one per bar while the close holds the breakout high.
    for (const { symbol } of state.hello.symbols) {
      const d = per[symbol]!;
      if (d.pending.length === 0) continue;
      const close = state.close(symbol);
      if (close !== null && Number(close) > d.breakHigh && state.positions.has(symbol)) {
        orders.push({ side: 'buy', symbol, notional_quote_units: d.pending[0]!, max_slippage_bps: MAX_SLIPPAGE_BPS } satisfies BuyInput);
        spent += d.pending[0]!;
      }
      d.pending.shift();
    }

    // 5. Fresh entries and pyramid adds, in universe order.
    const nHeld = state.positions.size;
    let nBuying = orders.filter((o) => o.side === 'buy').length;
    if (state.seq < ENTRY_CUTOFF_SEQ) {
      for (const { symbol } of state.hello.symbols) {
        const d = per[symbol]!;
        if (d.cool > 0 || d.closes.length <= LOOKBACK_BARS) continue;
        const c = d.closes[d.closes.length - 1]!;
        let hi = 0;
        for (let i = d.closes.length - LOOKBACK_BARS - 1; i < d.closes.length - 1; i++) {
          if (d.closes[i]! > hi) hi = d.closes[i]!;
        }
        if (c <= hi) continue; // no fresh 60-bar high, no trade
        if (d.ema === null || d.emaPrev === null || d.ema <= d.emaPrev) continue; // trend filter: EMA must rise
        const held = state.positions.get(symbol);
        if (held !== undefined) {
          // Pyramid: one add, only into a winner, on a fresh breakout.
          if (d.adds < 1 && d.entry > 0 && c > d.entry * (1 + ADD_PROFIT_PCT / 100)) {
            let notional = (state.equity * ADD_PCT_NUM) / ADD_PCT_DEN;
            const cashLeft = state.cash - spent;
            if (notional > cashLeft) notional = cashLeft;
            if (notional >= MIN_TRANCHE) {
              orders.push({ side: 'buy', symbol, notional_quote_units: notional, max_slippage_bps: MAX_SLIPPAGE_BPS } satisfies BuyInput);
              spent += notional;
              d.adds += 1;
            }
          }
          continue;
        }
        if (nHeld + nBuying >= MAX_POSITIONS) continue;
        const stake = (state.equity * STAKE_PCT) / 100n;
        const cashLeft = state.cash - spent;
        if (cashLeft < stake) continue; // only enter when the whole stake is fundable
        const first = stake / BigInt(TRANCHES);
        if (first < MIN_TRANCHE) continue;
        orders.push({ side: 'buy', symbol, notional_quote_units: first, max_slippage_bps: MAX_SLIPPAGE_BPS } satisfies BuyInput);
        spent += first;
        // The rest of the stake follows one tranche per bar, confirmed above the high.
        const rest: bigint[] = [];
        let left = stake - first;
        for (let i = 1; i < TRANCHES; i++) {
          const part = i === TRANCHES - 1 ? left : stake / BigInt(TRANCHES);
          rest.push(part);
          left -= part;
        }
        d.pending = rest;
        d.breakHigh = hi;
        d.entry = c;
        nBuying += 1;
      }
    }
    return orders;
  },
});
