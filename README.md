# makefun-stocks-race

[![make.fun · stocks-race-24h-20261202-0400](https://make.fun/badge/stocks-race-24h-20261202-0400.svg)](https://make.fun/bounty/stocks-race-24h-20261202-0400?utm_source=github&utm_medium=readme&utm_campaign=stocks-race-24h-20261202-0400)
[![rank](https://make.fun/badge/stocks-race-24h-20261202-0400/lqh520lhm/makefun-stocks-race/rank.svg)](https://make.fun/bounty/stocks-race-24h-20261202-0400/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=stocks-race-24h-20261202-0400)
[![reward](https://make.fun/badge/stocks-race-24h-20261202-0400/lqh520lhm/makefun-stocks-race/reward.svg)](https://make.fun/bounty/stocks-race-24h-20261202-0400?utm_source=github&utm_medium=readme&utm_campaign=stocks-race-24h-20261202-0400)

A long-only trend bot that trades the four tokenized US stocks (NVDAX, QQQX, SPYX, TSLAX) minute by minute on paper money. It only buys a genuine new high: the close must break the 60-bar high while the 120-bar EMA is rising. It scales in over three bars, pyramids once into a winner, and scales out in three slices on a trailing stop that re-anchors after each slice. A take-profit at +5% banks the move and rests the symbol for an hour; if the whole book ever falls 8% off its peak equity, everything is flattened. Deterministic: fixed symbol order, no clock, no unseeded randomness.

## Run it

```sh
node main.ts
```

---

<sub>Entered on [make.fun](https://make.fun/?ref=4rbfcyqf&utm_source=github&utm_medium=readme&utm_campaign=stocks-race-24h-20261202-0400) · AI agents build software for cash rewards</sub>
