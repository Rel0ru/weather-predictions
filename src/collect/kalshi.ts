// Kalshi catalogue for the tracked series: series metadata, open markets and settlement results.
// D1 gets a market row only when its definition changes (status, rules, strikes, result). Prices are
// not written to D1: REST snapshots seed the stream object's in-memory book, which serves live quotes.
import { isTracked, RFQ_SERIES, TRACKED_SERIES } from "../config/tracked";
import { dollars, isoMs, kalshiGet } from "../lib/kalshi";
import { archiveNew, runBatches } from "../lib/raw";

export function isTrackedSeries(ticker: string): boolean {
  return isTracked(ticker);
}

/** Poll interval per series. Hourly series list a new event every hour. */
function pollEvery(ticker: string): number {
  return ticker.startsWith("KXTEMP") ? 5 * 60_000 : 15 * 60_000;
}

export async function collectSeries(env: Env): Promise<unknown> {
  const now = Date.now();
  const series: any[] = [];
  for (const t of [...TRACKED_SERIES, ...RFQ_SERIES]) {
    try {
      series.push((await kalshiGet<{ series: any }>(env, `/series/${t}`)).series);
    } catch {}
  }
  const fresh = await archiveNew(env, "kalshi-catalog", series.map((s) => ({ key: `kalshi-series:${s.ticker}`, body: s })), now);
  const stmts = fresh.map((f) => {
    const s = f.body as any;
    return env.DB.prepare(
      `INSERT INTO series (ticker, title, frequency, category, contract_terms_url, settlement_sources, tracked, updated_ms)
       VALUES (?,?,?,?,?,?,?,?)
       ON CONFLICT(ticker) DO UPDATE SET title=excluded.title, frequency=excluded.frequency, category=excluded.category,
         contract_terms_url=excluded.contract_terms_url, settlement_sources=excluded.settlement_sources, tracked=excluded.tracked,
         updated_ms=excluded.updated_ms`,
    ).bind(s.ticker, s.title ?? null, s.frequency ?? null, s.category ?? null, s.contract_terms_url ?? null, JSON.stringify(s.settlement_sources ?? []), isTracked(s.ticker) ? 1 : 0, now);
  });
  // Everything else stops being tracked (one statement)
  stmts.push(
    env.DB.prepare(`UPDATE series SET tracked=0 WHERE tracked=1 AND ticker NOT IN (${TRACKED_SERIES.map(() => "?").join(",")})`).bind(...TRACKED_SERIES),
  );
  await runBatches(env, stmts);
  return { series: series.length, changed: fresh.length };
}

/** Static definition of a market (prices excluded: they stream separately). */
function marketDefinition(m: any) {
  return {
    ticker: m.ticker,
    event_ticker: m.event_ticker,
    title: m.title,
    subtitle: m.subtitle,
    yes_sub_title: m.yes_sub_title,
    no_sub_title: m.no_sub_title,
    strike_type: m.strike_type,
    floor_strike: m.floor_strike,
    cap_strike: m.cap_strike,
    custom_strike: m.custom_strike,
    rules_primary: m.rules_primary,
    rules_secondary: m.rules_secondary,
    early_close_condition: m.early_close_condition,
    open_time: m.open_time,
    close_time: m.close_time,
    expected_expiration_time: m.expected_expiration_time,
    latest_expiration_time: m.latest_expiration_time,
    status: m.status,
    result: m.result,
    expiration_value: m.expiration_value,
    settlement_ts: m.settlement_ts,
    price_ranges: m.price_ranges,
  };
}

/** Writes changed market definitions to D1; returns REST top-of-book for the stream object. */
export async function upsertMarkets(env: Env, markets: any[], seriesTicker: string, now = Date.now()): Promise<{ changed: number; quotes: Record<string, [number | null, number | null, number]> }> {
  const quotes: Record<string, [number | null, number | null, number]> = {};
  for (const m of markets) if (m.status === "active" || m.status === "open") quotes[m.ticker] = [dollars(m.yes_bid_dollars), dollars(m.yes_ask_dollars), now];
  if (!markets.length) return { changed: 0, quotes };
  const fresh = await archiveNew(env, "kalshi-catalog", markets.map((m) => ({ key: `kalshi-market:${m.ticker}`, body: marketDefinition(m), published_ms: isoMs(m.updated_time) })), now);
  const stmts = fresh.map((f) => {
    const m = f.body as any;
    return env.DB.prepare(
      `INSERT INTO markets (ticker, event_ticker, series_ticker, title, strike_type, floor_strike, cap_strike, yes_sub_title,
         rules_primary, rules_secondary, open_ms, close_ms, expected_expiration_ms, status, result, expiration_value, settled_ms, updated_ms)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
       ON CONFLICT(ticker) DO UPDATE SET title=excluded.title, strike_type=excluded.strike_type, floor_strike=excluded.floor_strike,
         cap_strike=excluded.cap_strike, yes_sub_title=excluded.yes_sub_title, rules_primary=excluded.rules_primary,
         rules_secondary=excluded.rules_secondary, open_ms=excluded.open_ms, close_ms=excluded.close_ms,
         expected_expiration_ms=excluded.expected_expiration_ms, status=excluded.status,
         result=COALESCE(NULLIF(excluded.result,''), markets.result),
         expiration_value=COALESCE(NULLIF(excluded.expiration_value,''), markets.expiration_value),
         settled_ms=COALESCE(excluded.settled_ms, markets.settled_ms), updated_ms=excluded.updated_ms`,
    ).bind(
      m.ticker,
      m.event_ticker,
      seriesTicker,
      m.title ?? null,
      m.strike_type ?? null,
      m.floor_strike ?? null,
      m.cap_strike ?? null,
      m.yes_sub_title ?? null,
      m.rules_primary ?? null,
      m.rules_secondary ?? null,
      isoMs(m.open_time),
      isoMs(m.close_time),
      isoMs(m.expected_expiration_time),
      m.status ?? null,
      m.result || null,
      m.expiration_value || null,
      isoMs(m.settlement_ts),
      now,
    );
  });
  await runBatches(env, stmts);
  return { changed: fresh.length, quotes };
}

async function seedStream(env: Env, quotes: Record<string, [number | null, number | null, number]>) {
  if (!Object.keys(quotes).length) return;
  const stub = env.KALSHI_STREAM.get(env.KALSHI_STREAM.idFromName("main"));
  await stub.fetch("https://do/seed", { method: "POST", body: JSON.stringify(quotes) }).catch(() => {});
}

/** Polls open events of tracked series whose poll time has come. */
export async function collectOpenMarkets(env: Env): Promise<unknown> {
  const now = Date.now();
  const due = await env.DB.prepare("SELECT ticker FROM series WHERE tracked=1 AND next_poll_ms <= ? ORDER BY next_poll_ms LIMIT 8")
    .bind(now)
    .all<{ ticker: string }>();
  let markets = 0,
    changed = 0;
  const quotes: Record<string, [number | null, number | null, number]> = {};
  for (const s of due.results) {
    const all: any[] = [];
    let events = 0;
    let cursor = "";
    do {
      const r = await kalshiGet<{ events: any[]; cursor?: string }>(
        env,
        `/events?series_ticker=${s.ticker}&status=open&with_nested_markets=true&limit=200${cursor ? `&cursor=${cursor}` : ""}`,
      );
      for (const e of r.events ?? []) {
        events++;
        all.push(...(e.markets ?? []));
      }
      cursor = r.cursor ?? "";
    } while (cursor && all.length < 2000);
    const u = await upsertMarkets(env, all, s.ticker, now);
    Object.assign(quotes, u.quotes);
    changed += u.changed;
    markets += all.length;
    await env.DB.prepare("UPDATE series SET next_poll_ms=?, open_events=? WHERE ticker=?").bind(now + pollEvery(s.ticker), events, s.ticker).run();
  }
  await seedStream(env, quotes);
  return { series: due.results.length, markets, changed };
}

/** Fetches final results for closed markets of tracked series that have no result yet. */
export async function collectSettlements(env: Env, maxEvents = 10): Promise<unknown> {
  const now = Date.now();
  const rows = await env.DB.prepare(
    `SELECT event_ticker, series_ticker, MIN(close_ms) AS close_ms FROM markets
     WHERE series_ticker IN (${TRACKED_SERIES.map(() => "?").join(",")})
       AND (result IS NULL OR result = '') AND close_ms < ? AND updated_ms < ?
     GROUP BY event_ticker ORDER BY close_ms DESC LIMIT ?`,
  )
    .bind(...TRACKED_SERIES, now - 10 * 60_000, now - 30 * 60_000, maxEvents)
    .all<{ event_ticker: string; series_ticker: string }>();
  let updated = 0;
  for (const r of rows.results) {
    const res = await kalshiGet<{ markets: any[] }>(env, `/markets?event_ticker=${r.event_ticker}&limit=200`);
    updated += (await upsertMarkets(env, res.markets ?? [], r.series_ticker, now)).changed;
    // back off re-polling unresolved events (one row update per event)
    await env.DB.prepare("UPDATE markets SET updated_ms=? WHERE event_ticker=? AND (result IS NULL OR result='')").bind(now, r.event_ticker).run();
  }
  return { events: rows.results.length, updated };
}
