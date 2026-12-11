// Kalshi catalogue: weather series, their open events/markets, and settlement results.
import { dollars, isoMs, kalshiGet } from "../lib/kalshi";
import { archiveNew, runBatches } from "../lib/raw";

const TRACK = /^KX(HIGH|LOW|TEMP|RAIN|SNOW|WIND|AVGT|WEEKHT|HEATA|HDD|CDD|PRECIP|FIRSTSNOW|MONTHLOW|MSNLOWT|SJCLOWT|DENHIGH|HOUHIGH|PHILHIGH|MINNYC|RFQ)|^KX[A-Z]{3,5}SNOWM$/;

export function isTrackedSeries(ticker: string, frequency?: string | null): boolean {
  if (!TRACK.test(ticker)) return false;
  if (ticker.startsWith("KXRFQ")) return true;
  return ["hourly", "daily", "weekly", "monthly", "custom"].includes(frequency ?? "");
}

/** Poll interval per series by frequency. */
function pollEvery(freq: string | null, ticker: string): number {
  if (ticker.startsWith("KXRFQ")) return 6 * 3600_000; // created on request; the stream DO discovers them
  if (freq === "hourly") return 5 * 60_000;
  if (freq === "daily") return 15 * 60_000;
  return 60 * 60_000;
}

export async function collectSeries(env: Env): Promise<unknown> {
  const now = Date.now();
  const res = await kalshiGet<{ series: any[] }>(env, `/series?category=${encodeURIComponent("Climate and Weather")}`);
  const series = res.series ?? [];
  const items = series.map((s) => ({ key: `kalshi-series:${s.ticker}`, body: s }));
  // RFQ weather series are not in the category list on every API version; fetch explicitly.
  for (const t of ["KXRFQRAIN", "KXRFQRAINHOURS"]) {
    if (!series.find((s) => s.ticker === t)) {
      try {
        const one = await kalshiGet<{ series: any }>(env, `/series/${t}`);
        series.push(one.series);
        items.push({ key: `kalshi-series:${t}`, body: one.series });
      } catch {}
    }
  }
  await archiveNew(env, "kalshi-catalog", items, now);
  const stmts = series.map((s) =>
    env.DB.prepare(
      `INSERT INTO series (ticker, title, frequency, category, contract_terms_url, settlement_sources, tracked, updated_ms)
       VALUES (?,?,?,?,?,?,?,?)
       ON CONFLICT(ticker) DO UPDATE SET title=excluded.title, frequency=excluded.frequency, category=excluded.category,
         contract_terms_url=excluded.contract_terms_url, settlement_sources=excluded.settlement_sources, tracked=excluded.tracked,
         updated_ms=excluded.updated_ms`,
    ).bind(
      s.ticker,
      s.title ?? null,
      s.frequency ?? null,
      s.category ?? null,
      s.contract_terms_url ?? null,
      JSON.stringify(s.settlement_sources ?? []),
      isTrackedSeries(s.ticker, s.frequency) ? 1 : 0,
      now,
    ),
  );
  await runBatches(env, stmts);
  return { series: series.length, tracked: series.filter((s) => isTrackedSeries(s.ticker, s.frequency)).length };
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

export async function upsertMarkets(env: Env, markets: any[], seriesTicker: string, now = Date.now()): Promise<number> {
  if (!markets.length) return 0;
  const items = markets.map((m) => ({ key: `kalshi-market:${m.ticker}`, body: marketDefinition(m), published_ms: isoMs(m.updated_time) }));
  const fresh = await archiveNew(env, "kalshi-catalog", items, now);
  const stmts: D1PreparedStatement[] = [];
  for (const m of markets) {
    stmts.push(
      env.DB.prepare(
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
      ),
    );
    // REST snapshot of the top of book as a fallback to the stream
    const bid = dollars(m.yes_bid_dollars);
    const ask = dollars(m.yes_ask_dollars);
    if (m.status === "active" || m.status === "open") {
      stmts.push(
        env.DB.prepare(
          `INSERT OR IGNORE INTO quotes (ticker, ts_ms, yes_bid, yes_ask, yes_bid_size, yes_ask_size, last_price, volume, open_interest, source)
           VALUES (?,?,?,?,?,?,?,?,?,?)`,
        ).bind(
          m.ticker,
          now,
          bid,
          ask,
          dollars(m.yes_bid_size_fp),
          dollars(m.yes_ask_size_fp),
          dollars(m.last_price_dollars),
          dollars(m.volume_fp),
          dollars(m.open_interest_fp),
          "rest",
        ),
      );
    }
  }
  await runBatches(env, stmts);
  return fresh.length;
}

/** Polls open events of tracked series whose poll time has come (bounded per run). */
export async function collectOpenMarkets(env: Env, maxSeries = 12): Promise<unknown> {
  const now = Date.now();
  const due = await env.DB.prepare(
    "SELECT ticker, frequency FROM series WHERE tracked=1 AND next_poll_ms <= ? ORDER BY next_poll_ms LIMIT ?",
  )
    .bind(now, maxSeries)
    .all<{ ticker: string; frequency: string | null }>();
  let markets = 0;
  let changed = 0;
  for (const s of due.results) {
    let cursor = "";
    let all: any[] = [];
    let events = 0;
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
    changed += await upsertMarkets(env, all, s.ticker, now);
    markets += all.length;
    await env.DB.prepare("UPDATE series SET next_poll_ms=?, open_events=? WHERE ticker=?")
      .bind(now + pollEvery(s.frequency, s.ticker), events, s.ticker)
      .run();
  }
  return { series: due.results.length, markets, changed };
}

/** Fetches final results for closed markets of tracked series that have no result yet. */
export async function collectSettlements(env: Env, maxEvents = 15): Promise<unknown> {
  const now = Date.now();
  const rows = await env.DB.prepare(
    `SELECT event_ticker, series_ticker, MIN(close_ms) AS close_ms FROM markets
     WHERE (result IS NULL OR result = '') AND close_ms < ? AND updated_ms < ?
     GROUP BY event_ticker ORDER BY close_ms DESC LIMIT ?`,
  )
    .bind(now - 10 * 60_000, now - 20 * 60_000, maxEvents)
    .all<{ event_ticker: string; series_ticker: string }>();
  let updated = 0;
  for (const r of rows.results) {
    const res = await kalshiGet<{ markets: any[] }>(env, `/markets?event_ticker=${r.event_ticker}&limit=200`);
    updated += await upsertMarkets(env, res.markets ?? [], r.series_ticker, now);
    // Stop re-polling events that remain unresolved: they come back when close_ms passes the next sweep.
    await env.DB.prepare("UPDATE markets SET updated_ms=? WHERE event_ticker=?").bind(now, r.event_ticker).run();
  }
  return { events: rows.results.length, updated };
}
