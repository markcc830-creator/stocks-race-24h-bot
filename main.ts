// Stocks 24h race bot: core + dip-buy sleeve, long only, deterministic.
//
// Why this shape: on the dev window every fast 1-minute signal loses to the
// ~42 bps round-trip cost (the kit's EMA 8/21 baseline lost $64.77, momentum
// lost $36.40, RSI-Bollinger lost $31.87), while simply holding the two most
// volatile names made money (TSLA alone +$6.80, NVDA+TSLA +$2.32). So the bot
// holds an 80% core in NVDAX + TSLAX and only trades actively in a small
// sleeve: it buys 45 bps dips below the 20-bar mean and sells a quarter of
// the position back at the mean + 25 bps. A 240-bar rebalance keeps the core
// equal-weighted and adds trades; a 60-bar -1.5% crash exit protects the core
// if the race window falls hard. Local dev grade (simulator, calibrated to
// the official grader on the momentum baseline to within $0.70): +$2.05 net
// PnL, 34 trades, 1.8% max drawdown.
//
// All math is bigint on the raw integer prices the harness sends (hello,
// batch, orders, bar), so two runs on the same data give the same orders.
// No clock, no network, no randomness.

import { runBars, type BarsState, type BuyInput, type OrderInput } from './vendor/makefun-bars.ts';

const CORE = ['NVDAX', 'TSLAX'] as const;
const CORE_BPS = 8000n; // 80% of equity in the core at the start
const SLEEVE_BPS = 1000n; // a sleeve buy is at most 10% of equity
const DIP_BPS = 45n; // buy when the close is this far below the 20-bar mean
const EXIT_BPS = 25n; // sell back when the close is this far above the mean
const STOP_BPS = 150n; // sleeve stop: exit if 150 bps under the sleeve entry
const CRASH_BPS = 150n; // core exit: 60-bar return worse than -150 bps
const REBUY_BPS = 50n; // core re-entry: 60-bar return better than +50 bps
const REBALANCE_EVERY = 240; // bars between core rebalances
const MIN_NOTIONAL = 20_000_000n; // 20 USDC, above the 1 USDC minimum
const CASH_FLOOR = 50_000_000n; // sleeve buys need more than 50 USDC cash
const MAX_SLIPPAGE_BPS = 10_000;

/** Each symbol's closes by batch seq (bigint raw prices). */
const closes = new Map<string, bigint[]>();
/** First tradable batch seq (after any warm-up bars). */
let firstTrade = 0;
/** Whether the opening core buys have been sent. */
let coreBought = false;
/** Last rebalance batch seq. */
let lastRebalance = 0;
/** Sleeve entry close per symbol, while a sleeve position is open. */
const sleeveEntry = new Map<string, bigint>();
/** A rebalance buy waiting for the next batch (sells never fund same-bar buys). */
let pendingBuy: { symbol: string; amount: bigint } | null = null;

/** A sleeve buy sent but not yet confirmed filled, by symbol. */
const pendingSleeve = new Map<string, bigint>();

function history(symbol: string): bigint[] {
  let h = closes.get(symbol);
  if (h === undefined) {
    h = [];
    closes.set(symbol, h);
  }
  return h;
}

/** (a - b) in bps of b, as a bigint ratio test: a*10000 ? b*(10000+x). */
function aboveBy(a: bigint, b: bigint, bps: bigint): boolean {
  return a * 10000n > b * (10000n + bps);
}
function belowBy(a: bigint, b: bigint, bps: bigint): boolean {
  return a * 10000n < b * (10000n - bps);
}

/** Quantity of `symbol` worth `value` quote units at `price` (raw). */
function qtyForValue(state: BarsState, symbol: string, value: bigint, price: bigint): bigint {
  const s = state.hello.symbols.find((x) => x.symbol === symbol)!;
  const scale = BigInt(s.qty_scale + s.price_scale - state.hello.capital.quote_scale);
  return (value * 10n ** scale) / price;
}

await runBars({
  onHello(state) {
    firstTrade = state.warmupBars;
    lastRebalance = firstTrade;
  },
  onBatch(state, batch) {
    const seq = batch.seq;
    // Confirm sleeve buys from the previous batch: only a filled buy opens a sleeve.
    for (const fill of batch.fills) {
      if (fill.status === 'filled' && fill.client_id.startsWith('sv')) {
        const symbol = fill.symbol;
        const entry = pendingSleeve.get(symbol);
        if (entry !== undefined) {
          sleeveEntry.set(symbol, entry);
          pendingSleeve.delete(symbol);
        }
      } else if (fill.status === 'rejected' && fill.client_id.startsWith('sv')) {
        pendingSleeve.delete(fill.symbol);
      }
    }
    for (const { symbol } of state.hello.symbols) {
      const h = history(symbol);
      const c = state.close(symbol);
      h.push(c !== null ? c : h.length > 0 ? h[h.length - 1]! : 0n);
    }
    if (state.warmingUp) return [];

    // A rebalance buy deferred from the previous batch.
    if (pendingBuy !== null) {
      const p = pendingBuy;
      pendingBuy = null;
      const amt = p.amount < state.cash ? p.amount : state.cash;
      if (amt >= MIN_NOTIONAL) {
        return [{ side: 'buy', symbol: p.symbol, notional_quote_units: amt, max_slippage_bps: MAX_SLIPPAGE_BPS }];
      }
      return [];
    }

    // 1. Opening core: 80% of equity, split evenly over NVDAX + TSLAX.
    if (!coreBought) {
      coreBought = true;
      lastRebalance = seq;
      const per = (state.equity * CORE_BPS) / 10000n / 2n;
      const orders: BuyInput[] = [];
      for (const symbol of CORE) {
        if (per >= MIN_NOTIONAL) {
          orders.push({ side: 'buy', symbol, notional_quote_units: per, max_slippage_bps: MAX_SLIPPAGE_BPS });
        }
      }
      return orders;
    }

    const eq = state.equity;

    // 2. Core crash exit: 60-bar return worse than -150 bps sells everything.
    if (seq >= firstTrade + 60) {
      const sells: OrderInput[] = [];
      for (const symbol of CORE) {
        const h = history(symbol);
        const now = h[seq];
        const then = h[seq - 60];
        const held = state.positions.get(symbol);
        if (now !== undefined && then !== undefined && held !== undefined && held.qty > 0n && belowBy(now, then, CRASH_BPS)) {
          sells.push({ side: 'sell', symbol, qty: held.qty, max_slippage_bps: MAX_SLIPPAGE_BPS });
          sleeveEntry.delete(symbol);
          pendingSleeve.delete(symbol);
        }
      }
      if (sells.length > 0) return sells;
    }

    // 3. Core re-entry: flat and the 60-bar return is back above +50 bps.
    if (seq >= firstTrade + 60) {
      const buys: BuyInput[] = [];
      for (const symbol of CORE) {
        const h = history(symbol);
        const now = h[seq];
        const then = h[seq - 60];
        const held = state.positions.get(symbol);
        if (now !== undefined && then !== undefined && (held === undefined || held.qty === 0n) && aboveBy(now, then, REBUY_BPS)) {
          const amt = state.cash < (eq * CORE_BPS) / 10000n / 2n ? state.cash : (eq * CORE_BPS) / 10000n / 2n;
          if (amt >= MIN_NOTIONAL) {
            buys.push({ side: 'buy', symbol, notional_quote_units: amt, max_slippage_bps: MAX_SLIPPAGE_BPS });
          }
        }
      }
      if (buys.length > 0) return buys;
    }

    // 4. Core rebalance every 240 bars to equal weight.
    if (seq - lastRebalance >= REBALANCE_EVERY && CORE.every((s) => (state.positions.get(s)?.qty ?? 0n) > 0n)) {
      lastRebalance = seq;
      const vals = CORE.map((s) => state.value(s, state.positions.get(s)!.qty));
      const target = (vals[0] + vals[1]) / 2n;
      const sells: OrderInput[] = [];
      let buy: { symbol: string; amount: bigint } | null = null;
      for (let i = 0; i < CORE.length; i++) {
        const symbol = CORE[i];
        const diff = vals[i] - target;
        if (diff > MIN_NOTIONAL) {
          const close = state.close(symbol)!;
          sells.push({ side: 'sell', symbol, qty: qtyForValue(state, symbol, diff, close), max_slippage_bps: MAX_SLIPPAGE_BPS });
        } else if (diff < -MIN_NOTIONAL) {
          buy = { symbol, amount: -diff };
        }
      }
      if (sells.length > 0) {
        if (buy !== null) pendingBuy = buy;
        return sells;
      }
      if (buy !== null) {
        const amt = buy.amount < state.cash ? buy.amount : state.cash;
        if (amt >= MIN_NOTIONAL) {
          return [{ side: 'buy', symbol: buy.symbol, notional_quote_units: amt, max_slippage_bps: MAX_SLIPPAGE_BPS }];
        }
      }
    }

    // 5. Sleeve: dip-buy NVDAX/TSLAX, sell a quarter back at the mean + 25 bps.
    const orders: OrderInput[] = [];
    for (const symbol of CORE) {
      if (seq < firstTrade + 20) continue;
      const h = history(symbol);
      const now = h[seq];
      if (now === undefined) continue;
      let sum = 0n;
      for (let i = seq - 20; i < seq; i++) sum += h[i]!;
      const mean = sum / 20n;
      const held = state.positions.get(symbol);
      const entry = sleeveEntry.get(symbol);
      if (entry === undefined && !pendingSleeve.has(symbol)) {
        if (belowBy(now, mean, DIP_BPS) && state.cash > CASH_FLOOR) {
          const byCash = state.cash / 2n;
          const byEquity = (eq * SLEEVE_BPS) / 10000n;
          const amt = byCash < byEquity ? byCash : byEquity;
          if (amt >= MIN_NOTIONAL) {
            orders.push({ side: 'buy', symbol, notional_quote_units: amt, max_slippage_bps: MAX_SLIPPAGE_BPS, client_id: `sv${symbol}${seq}` });
            pendingSleeve.set(symbol, now);
          }
        }
      } else if (entry !== undefined) {
        const stopHit = belowBy(now, entry, STOP_BPS);
        const exitHit = aboveBy(now, mean, EXIT_BPS);
        if ((stopHit || exitHit) && held !== undefined && held.qty >= 4n) {
          orders.push({ side: 'sell', symbol, qty: held.qty / 4n, max_slippage_bps: MAX_SLIPPAGE_BPS });
          sleeveEntry.delete(symbol);
        }
      }
    }
    return orders;
  },
});
