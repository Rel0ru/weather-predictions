# weather-predictions

Fair-price tool for Kalshi weather markets. For each recurring weather contract it computes its own
probability from the data that decides the outcome and shows it next to Kalshi's price.

It is not a weather app: every number is aimed at the official value named in a market's rules.

## What decides each market (verified against settled results)

| Family | Series (examples) | Settlement source | Check |
| --- | --- | --- | --- |
| Daily high / low (US) | KXHIGHNY, KXHIGHLAX, KXLOWTNYC, … | NWS Daily Climate Report (CLI) as relayed by The Weather Company at weather.com/kalshi | 200/200 events match the CLI value (Oct–Dec 2026) |
| Hourly temperature | KXTEMPNYCHS, KXTEMPCHIHS, KXTEMPLAXHS, KXTEMPMIAH | Kalshi Weather Index (Synoptic 1-minute ASOS, weighted, calibrated), value at minute :00 | 237/237 NYC hours match |
| Daily rain | KXRAIN, KXRAIND* | CLI precipitation via TWC; trace counts as 0 | pending |
| Wind | KXWINDSPEED* | NWS observed max sustained wind at the named station | pending |
| Monthly snow / rain | KX*SNOWM, KXRAIN*M | TWC daily snowfall / precip summed over the month | pending |
| Weather point markets | KXRFQRAIN, KXRFQRAINHOURS | NOAA MRMS MultiSensor QPE 01H Pass2 at the point's cell, HRRR fallback | 997/1000 (prior work) |

`docs/settlement.md` holds the per-series rebuild method and results as they are verified.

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

Nothing places orders or quotes. Any live trading or quoting needs the owner's explicit go-ahead first,
and will run behind hard per-order, daily-loss and exposure limits, a kill switch and a full order log.

## License

MIT
