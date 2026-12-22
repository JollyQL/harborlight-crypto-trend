# Harborlight Crypto Trend

Entry for `predicted-crypto-race-01`. `bot.mjs` is the live paper-trading bot (entrant's machine, predicted.gg API, env `CT_API_KEY` + `RACE_COMMIT8`, orders tagged `mf1.<commit8>.<n>`). `bind.mjs` places the far-below-touch resting bind order and writes `PREDICTED.json`. `main.ts` is the offline sandbox entrypoint copying `PREDICTED.json` to `/output`. Never commit API keys.
