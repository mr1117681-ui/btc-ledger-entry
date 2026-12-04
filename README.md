# BTC Ledger entry

A deterministic trading bot for the make.fun competition
"BTC Ledger: Trade 14 Assets, Keep the Most BTC"
(`u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4`).

The bot reads 15-minute candles for ETH, SOL and RAY quoted in BTC on stdin
(one JSON line per asset per step) and answers each line with exactly one
JSON decision: `hold`, or `buy`/`sell` with a whole-number percent (20–100)
of total holdings. It starts with 1 BTC of paper money, pays a 0.3% fee per
trade, and fills at the next candle's open. Score = final BTC ×
(1 − worst drawdown).

## Files

- `main.ts` — the bot (Node 22, no dependencies, no network, no randomness).
- `STRATEGY.md` — how the bot decides.
- `LICENSE` — MIT (added by `makefun init`).

## Strategy in one paragraph

Per asset, a fast EMA (8 candles) over a slow EMA (32 candles) on log closes,
entered only when the slow EMA is rising and the last 4 candles gained at
least 0.8% (clearing the 0.6% round-trip fee), never more than 3% above the
slow EMA; each entry risks 25% of holdings, max 60% exposed. Exits sell 100%
on trend flip, a 6% stretch above the slow EMA (take profit), a 5% trailing
stop, or a 6% portfolio drawdown guard. See `STRATEGY.md` for the full rules.

## Practice result (kit practice window, Dec 1–4 2026)

Offline replay of the practice window: **score 1.0315 BTC** (final 1.0434 BTC,
worst drawdown 1.14%, 10 filled trades) — vs hold baseline 1.0000 BTC and
momentum baseline 0.6208 BTC. Confirm with the official local grader:

```
node cli/makefun.mjs grade-local --kit <kit> --bot . --driver docker
```

(run from the kit directory)
