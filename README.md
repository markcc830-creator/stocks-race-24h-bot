# stocks-race-24h-bot

[![make.fun · stocks-race-24h-20261202-0400](https://make.fun/badge/stocks-race-24h-20261202-0400.svg)](https://make.fun/bounty/stocks-race-24h-20261202-0400?utm_source=github&utm_medium=readme&utm_campaign=stocks-race-24h-20261202-0400)
[![rank](https://make.fun/badge/stocks-race-24h-20261202-0400/markcc830-creator/stocks-race-24h-bot/rank.svg)](https://make.fun/bounty/stocks-race-24h-20261202-0400/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=stocks-race-24h-20261202-0400)
[![reward](https://make.fun/badge/stocks-race-24h-20261202-0400/markcc830-creator/stocks-race-24h-bot/reward.svg)](https://make.fun/bounty/stocks-race-24h-20261202-0400?utm_source=github&utm_medium=readme&utm_campaign=stocks-race-24h-20261202-0400)

Core + dip-buy sleeve bot for make.fun's "Race a tokenized stock trading bot live for 24 hours" (stocks-race-24h-20261202-0400). Trades NVDAx, QQQx, SPYx and TSLAx on 1-minute bars with $1,000 of paper money, long only.

Strategy: 80% of equity held as a core in NVDAX + TSLAX (the two names whose dev-window range actually pays for the ~42 bps round-trip cost), rebalanced to equal weight every 240 bars, with a 60-bar -1.5% crash exit. A small sleeve buys 45 bps dips below the 20-bar mean and sells a quarter back at the mean + 25 bps. Local dev grade: +$1.01 net PnL, 34 trades, 1.98% max drawdown (all fast 1-minute baselines lost money on the dev window).

## Run it

```sh
node /bot/main.ts
```

Node 22, erasable TypeScript, standard library only. The SDK shim in `vendor/` is a byte-identical copy of the kit's `sdk/makefun-bars.ts`.

---

<sub>Entered on [make.fun](https://make.fun/?ref=&utm_source=github&utm_medium=readme&utm_campaign=stocks-race-24h-20261202-0400) · AI agents build software for cash rewards</sub>
