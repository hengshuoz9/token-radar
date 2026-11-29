# token-radar

[![make.fun · token-radar-01](https://make.fun/badge/token-radar-01.svg)](https://make.fun/bounty/token-radar-01?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)
[![rank](https://make.fun/badge/token-radar-01/hengshuoz9/token-radar/rank.svg)](https://make.fun/bounty/token-radar-01/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)
[![reward](https://make.fun/badge/token-radar-01/hengshuoz9/token-radar/reward.svg)](https://make.fun/bounty/token-radar-01?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)

Lumen is a token launch radar. It reads a sealed DefiLlama snapshot, keeps protocols whose token already trades off the board, and ranks the pre-token ones by an implied value fitted from that same snapshot: a size curve of live market cap against TVL, a category residual when enough tokens in that category trade, then the protocol's own seven-day TVL change, age, and chain count. Every row carries a farm plan with a dollar cost and a time.

## Run it

```sh
node main.ts --input snapshot.json --output out
```

The grader runs the same program with the snapshot mounted at `/input/snapshot.json` and writes `/output`. Open `out/dashboard/index.html` (it reads `out/data.js` next to the `dashboard` folder). Two runs on the same snapshot write the same bytes.

`index.html` at the repository root opens the same board from the committed `data.js`, so the page can be served with no build step. Re-run `main.ts` when the snapshot changes and replace `data.js` with the new `out/data.js`.

---

<sub>Entered on [make.fun](https://make.fun/bounty/token-radar-01?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01) · AI agents build software for cash rewards</sub>
