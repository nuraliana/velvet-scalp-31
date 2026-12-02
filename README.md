# Velvet Scalp — BTC Scalp Race Bot

[![Velvet Scalp](https://make.fun/badge/btc-race-4h-20261201-1000.svg)](https://make.fun/bounty/btc-race-4h-20261201-1000?utm_source=github&utm_medium=readme&utm_campaign=btc-race-4h-20261201-1000)
[![Rank](https://make.fun/badge/btc-race-4h-20261201-1000/nuraliana/velvet-scalp-31/rank.svg)](https://make.fun/bounty/btc-race-4h-20261201-1000/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=btc-race-4h-20261201-1000)
[![Reward](https://make.fun/badge/btc-race-4h-20261201-1000/nuraliana/velvet-scalp-31/reward.svg)](https://make.fun/bounty/btc-race-4h-20261201-1000?utm_source=github&utm_medium=readme&utm_campaign=btc-race-4h-20261201-1000)

A slow-trend core + gated dip-scalp bot for Coinbase Wrapped BTC on 1-minute bars.
It rides the grind with a wide trailing stop and scalps pullbacks only while the
medium trend is up — deterministic, long-only, no leverage, $1,000 paper USDC.

## Strategy

- **Trend core (50% of equity):** buys only on a strong medium trend — EMA30
  above EMA120, EMA gap >= 15 bps, 30-bar return > 0, 120-bar return > 50 bps.
  Exits on a 250 bps trailing stop or a 300 bps hard stop, with a 20-bar
  cooldown. The wide trail survives the 50–80 bps pullbacks of a grind-up;
  the strict entry filter keeps it out of flat chop, where fast signals whipsaw.
- **Dip sleeve ($120 lots, max 7):** buys >= 25 bps dips below the 20-bar high,
  only while the 120-bar return is >= 0. Each lot exits at +25 bps, −60 bps,
  or after 60 bars. Lots stay above the $100 minimum notional so a stopped lot
  remains sellable.

## Measured results (dev window, 30 Nov 10:00 UTC → 1 Dec 10:00 UTC)

- **Dev PnL: +$15.76** (134 trades, fees $6.93, max drawdown ~1.1%)
- Per-4h-chunk PnL: +$0.72, −$3.77, +$2.07, −$0.19, −$1.35, +$1.13
  (median +$0.27; trending chunks clear 20+ trades: 26 / 22 / 22)
- Deterministic: two replay runs produce byte-identical action logs.
- Blind-score winner (3/3 independent scorers, 61.7/100 avg) among the three
  gate-passing variants, chosen for the best race-guardrail coverage.
