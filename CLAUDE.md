# CLAUDE.md

Fair-price tool for Kalshi weather markets (Cloudflare Worker + D1 + R2 + one Durable Object).

**Ended 2026-12-19; repository archived.** Worker, Durable Object, cron, D1 database and R2 bucket were deleted,
and CI no longer deploys. The rest of this file describes the project as it ran.

## Checks
- `npm ci && npx wrangler types && npm run check` (tsc + vitest). CI runs the same on every PR.

## Deploy
- GitHub Actions `ci.yml` runs checks only. The deploy job (D1 migrations, then `wrangler deploy` on push to
  `main`) was removed when the project ended; it is in git history before 2026-12-19.
- Changes land through a PR, squash-merged. Never push to `main`.
- Worker secrets (set with `wrangler secret put`): `KALSHI_API_KEY_ID` / `KALSHI_PRIVATE_KEY_B64`
  (the read-only "App" key, Ed25519), `ADMIN_TOKEN` (dashboard/API access).
- The full-access Kalshi key (`KALSHI_FULL_ACCESS_*` in the session env) is not deployed. Live orders or
  quotes require the owner's explicit approval in conversation first.

## Conventions
- Settlement first: every series family has its outcome rebuilt from raw data and checked against
  Kalshi's settled `expiration_value` before any model for it is trusted. Results go in `docs/settlement.md`.
- Point-in-time data: every input is archived as first seen (`src/lib/raw.ts`: R2 bundle + `raw_items`).
  Backtests may use only inputs whose arrival time is before the prediction time.
- Climate days (CLI) are local standard time all year (`src/lib/time.ts`).
- Kalshi keys are shared with other apps: keep REST under ~1 req/s on average (`kalshiGet` paces calls).
- Scope is `src/config/tracked.ts` (7 traded series + RFQ rain point markets, 39 CLI stations, 4 index cities).
  Don't add series or inputs without a reason tied to those markets.
- D1 budget: under 10M rows written a month (~14k/hour). Streams (quotes, trades, order books, RFQs, index
  station readings) go to R2 only; live quotes come from the stream DO's memory. Write D1 rows only on change.
  Check `d1AnalyticsAdaptiveGroups.rowsWritten` after any change that adds writes.
- D1 has a 100 bound-parameter limit per statement: chunk `IN (...)` lists (see `archiveNew`).
- Requests to NWS/AWC/weather.com send the generic `USER_AGENT` var, never personal details.
- Tomorrow.io free key: max 25 calls/hour, enforce in code if used.

## Layout
- `src/collect/*` collectors, `src/stream/kalshiStream.ts` WebSocket DO, `src/lib/*` shared helpers,
  `src/web/*` dashboard/API, `scripts/` operational and research scripts, `test/` vitest with fixtures.
