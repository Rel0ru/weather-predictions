# weather-predictions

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

## Architecture

- **Cloudflare Worker** (`src/`), cron every minute:
  - `collect/weatherIndex.ts` – Kalshi weather index, all 13 cities, per-minute values with per-station readings.
  - `collect/metar.ts` – METAR/SPECI for every settlement station, index member and context station.
  - `collect/twc.ts` – weather.com/kalshi climate portal: every version of every station-day plus report history.
  - `collect/cli.ts` – NWS CLI products from api.weather.gov.
  - `collect/nbm.ts` – National Blend of Models text guidance (NBH, NBS, NBP percentiles, NBE, NBX) for our stations.
  - `collect/kalshi.ts` – weather series, open markets, settlement results.
- **Durable Object** `KalshiStream` – one authenticated WebSocket: ticker, trades, order-book deltas,
  lifecycle (settlement) events and the RFQ communications channel for weather markets.
- **Storage** – every input is stored as first published with the time it arrived:
  raw payloads in R2 (`raw/<source>/YYYY/MM/DD/…jsonl.gz`), indexed in D1 (`raw_items`, `raw_latest`);
  parsed tables in D1 for querying. NBM keeps the station blocks we use plus S3 key, ETag and LastModified.

## Using it

Open `https://weather-predictions.reloru.workers.dev/?key=<ADMIN_TOKEN>` once; a cookie keeps you signed in.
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

GitHub Actions (`.github/workflows/ci.yml`) runs the checks on every PR and push. On push to `main` it
applies D1 migrations and runs `wrangler deploy`. Worker secrets (`KALSHI_API_KEY_ID`,
`KALSHI_PRIVATE_KEY_B64` – the read-only key – and `ADMIN_TOKEN`) are set with `wrangler secret put`.

## Trading

Paper trading only (`src/trading/`): simulated taker fills at the displayed ask, behind per-order, per-event,
total-exposure and daily-loss limits and a kill switch (Paper trading page, or `POST /api/risk`).
Live trading is hard-disabled in code (`getRisk` forces `live_enabled=false`); enabling it needs the
owner's explicit go-ahead and a code change. The deployed Kalshi key is read-only.

## License

MIT
