// Hourly temperature events (Kalshi weather index at the top of an Eastern-time hour).
import { climFor, hourlyDistribution } from "../model/hourlyIndex";
import { localToUtc } from "../lib/time";
import { eventHour, openEvents } from "./markets";
import type { EventPrediction } from "./predict";

export const HOURLY_MODEL = "hourly_index_v1";

export const HOURLY_SERIES: Record<string, string> = {
  KXTEMPNYCHS: "nyc",
  KXTEMPCHIHS: "chicago",
  KXTEMPLAXHS: "la-coastal",
  KXTEMPMIAH: "miami",
};

async function indexAt(env: Env, city: string, atMs: number, now: number): Promise<{ v: number; t: number } | null> {
  return await env.DB.prepare(
    "SELECT v, t_ms AS t FROM index_points WHERE city=? AND t_ms <= ? AND value_seen_ms <= ? AND v IS NOT NULL ORDER BY t_ms DESC LIMIT 1",
  )
    .bind(city, atMs, now)
    .first<{ v: number; t: number }>();
}

export const hourlySkips: string[] = [];

export async function predictHourlyEvents(env: Env, now: number): Promise<EventPrediction[]> {
  const events = await openEvents(env, Object.keys(HOURLY_SERIES), now);
  const out: EventPrediction[] = [];
  hourlySkips.length = 0;
  for (const [ev, ms] of events) {
    const city = HOURLY_SERIES[ms[0].series_ticker];
    const eh = eventHour(ev);
    if (!city || !eh) {
      hourlySkips.push(`${ev}: unparsed`);
      continue;
    }
    const tz = /\bEDT\b/.test(ms[0].rules_primary ?? "") ? "Etc/GMT+4" : "Etc/GMT+5"; // rules quote EST/EDT
    const H = localToUtc(eh.date, eh.hour, tz);
    if (H <= now - 60_000) {
      hourlySkips.push(`${ev}: past ${H}`);
      continue;
    }
    const cur = await indexAt(env, city, now, now);
    if (!cur || now - cur.t > 20 * 60_000) {
      hourlySkips.push(`${ev}: no fresh index ${JSON.stringify(cur)}`);
      continue; // no fresh index value: no prediction
    }
    const past = await indexAt(env, city, cur.t - 30 * 60_000, now);
    const lead = (H - cur.t) / 60_000;
    const hourUtc = new Date(H).getUTCHours();
    const f = { city, lead_min: lead, it: cur.v, trend: past ? cur.v - past.v : 0, clim: climFor(city, hourUtc, lead), hour_utc: hourUtc };
    out.push({
      event_ticker: ev,
      series_ticker: ms[0].series_ticker,
      title: ms[0].title,
      close_ms: Math.max(...ms.map((m) => m.close_ms ?? 0)),
      model: HOURLY_MODEL,
      dist: hourlyDistribution(f),
      features: { ...f, index_t: cur.t, target_ms: H },
      markets: ms,
    });
  }
  return out;
}
