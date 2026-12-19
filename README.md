# weather-predictions

> **Ended on 2026-12-19. This repository is archived and nothing is deployed.** The Worker, its Durable
> Object, the cron trigger, the D1 database `weather-predictions` and the R2 bucket `weather-predictions-raw`
> were deleted, so the recorded data is gone. CI now runs checks only; it no longer deploys. Reason: Kalshi's
> prices beat the models on every family (see "Current results"), so nothing ever traded live.
> Redeploying would need a new D1 database (its id in `wrangler.jsonc`), a new R2 bucket, the deploy job
> restored from git history and the Worker secrets set again.

Fair-price tool for Kalshi weather markets. For each recurring weather contract it computes its own
probability from the data that decides the outcome and shows it next to Kalshi's price.

It is not a weather app: every number is aimed at the official value named in a market's rules.

## What decides each market (verified against settled results)

| Family | Series (examples) | Settlement source | Check |
| --- | --- | --- | --- |
| Daily high / low (US) | KXHIGHNY, KXHIGHLAX, KXLOWTNYC, … | NWS Daily Climate Report (CLI) via The Weather Company; CLI extremes = 5-minute averages of 1-minute ASOS °F | 3,204/3,204 events |
| Hourly temperature | KXTEMPNYCHS, KXTEMPCHIHS, KXTEMPLAXHS, KXTEMPMIAH | Kalshi Weather Index at minute :00 **Eastern**; rebuilt exactly from station readings | 3,152/3,153 events |
| Daily rain | KXRAIN, KXRAIND* | CLI precipitation via TWC; trace counts as 0 | 2,354/2,354 markets |
| Wind | KXWINDSPEED* | Max of CLI "highest wind speed" over the days | 8/8 events |
| Monthly rain | KXRAIN*M | Sum of daily CLI precipitation (as of determination) | all differences explained |
| Monthly snow | KX*SNOWM | TWC snowfall | pending (no recent settled markets) |
| Weather point markets | KXRFQRAIN, KXRFQRAINHOURS | NOAA MRMS MultiSensor QPE 01H Pass2 at the point's cell, HRRR fallback | 600/600 sampled markets |

`docs/settlement.md` has the rebuild method and results; `docs/models.md` has the models and how they score.

## Current results (out of sample, Oct 1 – Dec 10, 2026)

| Family | Model vs climatology | Model vs Kalshi's price (same moments) | Simulated trading |
| --- | --- | --- | --- |
| Daily high | log loss 2.02 vs 3.90 | market better (Brier 0.114 vs 0.155) | −$265 over 6,080 trades |
| Daily low | log loss 2.06 vs 3.62 | market better | −$408 over 5,714 trades |
| Hourly index | beats persistence at every lead | market better (0.094 vs 0.151) | −$50 over 1,172 trades |
| Daily rain | Brier 0.058 vs 0.256 | market better (0.093 vs 0.102) | −$21 over 763 trades |

Kalshi's prices are better than models built on public NBM guidance plus hourly METARs, so nothing trades
live. Paper trading continues so live evidence accumulates.

## Scope

Tracked series (`src/config/tracked.ts`), chosen by trading activity (79% of weather contracts traded over
24 h, 15% of quote rows): **KXRAIN**, the four hourly temperature series **KXTEMPNYCHS, KXTEMPMIAH,
KXTEMPLAXHS, KXTEMPCHIHS**, and Houston's daily **KXHIGHTHOU / KXLOWTHOU**. Weather point markets
(**KXRFQRAIN, KXRFQRAINHOURS**) are recorded from the RFQ channel. Inputs are limited to what these use:
the 39 CLI stations named by KXRAIN (Houston/Hobby among them) and the four weather-index cities.

## Architecture

- **Cloudflare Worker** (`src/`), cron every minute:
  - `collect/weatherIndex.ts` – Kalshi weather index for nyc, miami, la-coastal, chicago (values and per-station readings).
  - `collect/metar.ts`, `collect/hfMetar.ts` – hourly METAR/SPECI and 5-minute METARs for the 39 CLI stations.
  - `collect/twc.ts` – weather.com/kalshi daily climate table for those stations, every version, plus report history.
  - `collect/cli.ts` – NWS CLI products for those stations.
  - `collect/nbm.ts` – NBM text guidance (NBH, NBS, NBP) for those stations.
  - `collect/kalshi.ts` – tracked series, their open markets and settlement results.
- **Durable Object** `KalshiStream` – one authenticated WebSocket: ticker, trades and order-book deltas for the
  tracked markets, lifecycle events, and RFQ messages for weather point markets. It holds the live top of book
  in memory for the models.
- **Storage** – R2 is the archive: every input and every WebSocket message as first seen, with its arrival time
  (`raw/<source>/YYYY/MM/DD/…jsonl.gz`; streams under `raw/kalshi-ws/` and `raw/kalshi-rfq/`).
  D1 holds only what the live engine queries: index values, METARs, CLI/TWC values, NBM file index, market
  definitions, predictions and paper orders. Budget: under 10M D1 rows written a month.

## Using it

(While deployed, until 2026-12-19.) Open `https://weather-predictions.reloru.workers.dev/?key=<ADMIN_TOKEN>` once; a cookie keeps you signed in.
`/api/health` returns collector status as JSON.

## Development

```
npm ci
npx wrangler types
npm run check            # typecheck + tests
scripts/health.sh        # collector status (needs ADMIN_TOKEN)
scripts/d1.sh "SQL"      # query the remote D1 database
```

## Deploy

GitHub Actions (`.github/workflows/ci.yml`) runs the checks on every PR and push. Until the project ended it
also applied D1 migrations and ran `wrangler deploy` on push to `main`; that job was removed on 2026-12-19. Worker secrets (`KALSHI_API_KEY_ID`,
`KALSHI_PRIVATE_KEY_B64` – the read-only key – and `ADMIN_TOKEN`) are set with `wrangler secret put`.

## Trading

Paper trading only (`src/trading/`): simulated taker fills at the displayed ask, behind per-order, per-event,
total-exposure and daily-loss limits and a kill switch (Paper trading page, or `POST /api/risk`).
Live trading is hard-disabled in code (`getRisk` forces `live_enabled=false`); enabling it needs the
owner's explicit go-ahead and a code change. The deployed Kalshi key is read-only.

## License

MIT
