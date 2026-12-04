# Strategy — BTC Ledger bot

## Goal

Maximise `final BTC × (1 − worst drawdown)` over 288 fifteen-minute candles of
ETH, SOL and RAY quoted in BTC. Because the score multiplies final wealth by
one minus the worst drawdown, avoiding deep equity dips matters as much as
catching upside: a 10% drawdown costs 10% of the score even if the price later
recovers.

## How the bot decides

Per asset it keeps the history of log closes and two exponential moving
averages: a fast EMA (8 candles ≈ 2h) and a slow EMA (32 candles ≈ 8h).

- **Enter (buy 25% of total holdings):** only after a 32-candle warm-up, when
  the fast EMA is above the slow EMA (uptrend) and the slow EMA itself is
  rising over the last 8 candles, the last 4 candles rose at least 0.8% in log
  terms (momentum confirmation that clears the 0.6% round-trip fee), and the
  price is no more than 3% above the slow EMA (not chasing an overextended
  move). No new entries in the last 20 steps of the window, and an 8-step
  cooldown after any sell of the same asset to avoid whipsawing through the
  0.3% fee.
- **Exit (sell 100%):** when the fast EMA crosses back below the slow EMA, when
  the price stretches more than 6% above the slow EMA (take profit into a
  stretched move — alt/BTC ratios mean-revert), when the close falls 5%
  below the highest close seen since entry (trailing stop), or when total
  equity falls more than 6% below its peak (portfolio drawdown guard —
  de-risk to BTC immediately).
- **Sizing:** each entry risks 25% of estimated total holdings, capped so total
  exposure never exceeds 60% of holdings and the spend never exceeds the BTC
  balance on hand. Minimum trade size (20%) is always respected.

## Bookkeeping

The bot tracks its own ledger (BTC balance + positions valued at latest
close) so it can size trades against estimated total holdings E. A buy or sell
is modelled as filling at the next candle's open with the 0.3% fee, exactly as
the harness does; if the asset has no candle at the next step the pending
order is dropped as unfilled. All decisions are deterministic — no randomness,
no wall-clock, no network — so two runs produce identical answers.

## Why this shape

- 15-minute alt/BTC ratios are noisy, so a single-candle signal would churn
  through fees (0.6% per round trip). The EMA crossover + momentum filter only
  trades sustained moves.
- The trailing stop and the 6% drawdown guard directly protect the
  `(1 − drawdown)` half of the score, which a pure buy-and-hold gives away.
- Capping exposure at 60% keeps dry powder in BTC so a drawdown guard exit can
  actually be funded and re-entry stays possible.
