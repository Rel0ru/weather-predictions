// Open markets grouped by event, with the latest quote per market.

export interface MarketRow {
  ticker: string;
  event_ticker: string;
  series_ticker: string;
  title: string | null;
  strike_type: string | null;
  floor_strike: number | null;
  cap_strike: number | null;
  yes_sub_title: string | null;
  rules_primary: string | null;
  close_ms: number | null;
  status: string | null;
}

export interface Quote {
  yes_bid: number | null;
  yes_ask: number | null;
  ts_ms: number;
}

export async function openEvents(env: Env, seriesLike: string[], now: number): Promise<Map<string, MarketRow[]>> {
  const where = seriesLike.map(() => "series_ticker LIKE ?").join(" OR ");
  const r = await env.DB.prepare(
    `SELECT ticker, event_ticker, series_ticker, title, strike_type, floor_strike, cap_strike, yes_sub_title, rules_primary, close_ms, status
     FROM markets WHERE (${where}) AND status IN ('active','open') AND close_ms > ?`,
  )
    .bind(...seriesLike, now)
    .all<MarketRow>();
  const out = new Map<string, MarketRow[]>();
  for (const m of r.results) {
    const list = out.get(m.event_ticker) ?? [];
    list.push(m);
    out.set(m.event_ticker, list);
  }
  return out;
}

export async function latestQuotes(env: Env, tickers: string[], now: number): Promise<Map<string, Quote>> {
  const out = new Map<string, Quote>();
  for (let i = 0; i < tickers.length; i += 90) {
    const part = tickers.slice(i, i + 90);
    const ph = part.map(() => "?").join(",");
    const r = await env.DB.prepare(
      `SELECT q.ticker, q.yes_bid, q.yes_ask, q.ts_ms FROM quotes q
       JOIN (SELECT ticker, MAX(ts_ms) AS mt FROM quotes WHERE ticker IN (${ph}) AND ts_ms <= ? GROUP BY ticker) x
       ON q.ticker = x.ticker AND q.ts_ms = x.mt`,
    )
      .bind(...part, now)
      .all<{ ticker: string; yes_bid: number | null; yes_ask: number | null; ts_ms: number }>();
    for (const q of r.results) out.set(q.ticker, { yes_bid: q.yes_bid, yes_ask: q.yes_ask, ts_ms: q.ts_ms });
  }
  return out;
}

const MON: Record<string, number> = { JAN: 1, FEB: 2, MAR: 3, APR: 4, MAY: 5, JUN: 6, JUL: 7, AUG: 8, SEP: 9, OCT: 10, NOV: 11, DEC: 12 };

/** Date in an event ticker: KXHIGHNY-26DEC11 -> 2026-12-11, KXRAINDNYC-261231 -> 2026-12-31. */
export function eventDate(eventTicker: string): string | null {
  const part = eventTicker.split("-")[1] ?? "";
  let m = part.match(/^(\d{2})([A-Z]{3})(\d{2})$/);
  if (m && MON[m[2]]) return `20${m[1]}-${String(MON[m[2]]).padStart(2, "0")}-${m[3]}`;
  m = part.match(/^(\d{2})(\d{2})(\d{2})$/);
  if (m) return `20${m[1]}-${m[2]}-${m[3]}`;
  return null;
}

/** Hourly events: KXTEMPNYCHS-26DEC1102 -> { date: 2026-12-11, hour: 2 } (Eastern standard time). */
export function eventHour(eventTicker: string): { date: string; hour: number } | null {
  const m = (eventTicker.split("-")[1] ?? "").match(/^(\d{2})([A-Z]{3})(\d{2})(\d{2})$/);
  if (!m || !MON[m[2]]) return null;
  return { date: `20${m[1]}-${String(MON[m[2]]).padStart(2, "0")}-${m[3]}`, hour: +m[4] };
}
