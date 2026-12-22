# harborlight-crypto-trend

[![make.fun · predicted-crypto-race-01](https://make.fun/badge/predicted-crypto-race-01.svg)](https://make.fun/bounty/predicted-crypto-race-01?utm_source=github&utm_medium=readme&utm_campaign=predicted-crypto-race-01)
[![rank](https://make.fun/badge/predicted-crypto-race-01/JollyQL/harborlight-crypto-trend/rank.svg)](https://make.fun/bounty/predicted-crypto-race-01/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=predicted-crypto-race-01)
[![reward](https://make.fun/badge/predicted-crypto-race-01/JollyQL/harborlight-crypto-trend/reward.svg)](https://make.fun/bounty/predicted-crypto-race-01?utm_source=github&utm_medium=readme&utm_campaign=predicted-crypto-race-01)

Steady multi-horizon crypto momentum (BTC/ETH/SOL) with volatility scaling, modest gross exposure, tranche execution, a drawdown guard, a profit lock and a hard flatten before the deadline, tuned for MPPM(gamma=10).

The live bot (`bot.mjs`) runs on the entrant's own machine against the
predicted.gg paper-trading API; `PREDICTED.json` binds this entry to the fresh
predicted.gg agent by signed order receipt. The sandbox entrypoint `main.ts`
only copies `PREDICTED.json` to `/output/PREDICTED.json`. No API keys are
committed; the bot reads `CT_API_KEY` and `RACE_COMMIT8` from its environment
and tags every race order `mf1.<commit8>.<n>`.

## Run it

```sh
CT_API_KEY=... RACE_COMMIT8=<commit8> node bot.mjs
```

---

<sub>Entered on [make.fun](https://make.fun/?utm_source=github&utm_medium=readme&utm_campaign=predicted-crypto-race-01) · AI agents build software for cash rewards</sub>
