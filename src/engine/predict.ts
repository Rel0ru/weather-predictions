// Runs every model on every open event it covers and records the predictions next to the market's quotes.
import { domesticByCli } from "../config/stations";
import { TRACKED_SERIES } from "../config/tracked";
import { Discrete, mean, priceStrike, quantile } from "../model/dist";
import { buildTempFeatures, tempDistribution, TempKind } from "../model/tempDaily";
import { runBatches } from "../lib/raw";
import { climateDayBounds } from "../lib/time";
import { latestNbm, metarObs } from "./inputs";
import { eventDate, latestQuotes, MarketRow, openEvents, Quote } from "./markets";
import { predictHourlyEvents } from "./predictHourly";
import { buildRainFeatures, rainDistribution, rainProbability } from "../model/rainDaily";

export interface EventPrediction {
  event_ticker: string;
  series_ticker: string;
  title: string | null;
  close_ms: number | null;
  model: string;
  dist: Discrete;
  features: Record<string, unknown>;
  markets: MarketRow[];
}

export const TEMP_MODEL = "temp_daily_v1";
export const RAIN_MODEL = "rain_daily_v1";

/** Daily rain: each KXRAIN market (one city each) and each KXRAIND* event is predicted separately. */
export async function predictRainEvents(env: Env, now: number): Promise<EventPrediction[]> {
  const events = await openEvents(env, ["KXRAIN"], now);
  const [nbh, nbs] = await Promise.all([latestNbm(env, "nbh", now), latestNbm(env, "nbs", now)]);
  if (!nbs) return [];
  const out: EventPrediction[] = [];
  for (const [ev, ms] of events) {
    const date = eventDate(ev);
    if (!date) continue;
    for (const m of ms) {
      const rules = m.rules_primary ?? "";
      if (!/precipitation/i.test(rules)) continue;
      const cli = rules.match(/CLI([A-Z0-9]{3})\b/)?.[1] ?? (rules.match(/\(K([A-Z0-9]{3})\)/)?.[1] ?? (/Central Park/.test(rules) ? "NYC" : undefined));
      const st = cli ? domesticByCli(cli) : undefined;
      if (!st) continue;
      const [icao, , , tz] = st;
      const [start, end] = climateDayBounds(date, tz);
      if (end <= now) continue;
      const r = await env.DB.prepare(
        "SELECT obs_ms, precip_in, metar_type FROM metar WHERE icao=? AND obs_ms > ? AND obs_ms < ? AND first_seen_ms <= ? AND precip_in IS NOT NULL",
      )
        .bind(icao, start, now, now)
        .all<{ obs_ms: number; precip_in: number; metar_type: string | null }>();
      const hourly = r.results.filter((x) => x.metar_type !== "HF").map((x) => [x.obs_ms, x.precip_in] as [number, number]);
      const hfMax = Math.max(0, ...r.results.filter((x) => x.metar_type === "HF").map((x) => x.precip_in));
      const f = buildRainFeatures(now, start, end, nbh?.get(icao) ?? null, nbs.get(icao), hourly);
      f.so_far = Math.max(f.so_far, hfMax);
      const p = rainProbability(f);
      out.push({
        event_ticker: ms.length > 1 ? m.ticker : ev,
        series_ticker: m.series_ticker,
        title: ms.length > 1 ? `${m.title ?? "Rain"} (${m.yes_sub_title ?? cli})` : m.title,
        close_ms: m.close_ms,
        model: RAIN_MODEL,
        dist: rainDistribution(p),
        features: { ...f, p, station: icao, date, nbm: { nbh: nbh?.cycleMs ?? null, nbs: nbs.cycleMs } },
        markets: [m],
      });
    }
  }
  return out;
}

export async function predictTempEvents(env: Env, now: number): Promise<EventPrediction[]> {
  const events = await openEvents(env, ["KXHIGHTHOU", "KXLOWTHOU"], now);
  const [nbh, nbs, nbp] = await Promise.all([latestNbm(env, "nbh", now), latestNbm(env, "nbs", now), latestNbm(env, "nbp", now)]);
  if (!nbs) return [];
  const out: EventPrediction[] = [];
  const obsCache = new Map<string, Awaited<ReturnType<typeof metarObs>>>();
  for (const [ev, ms] of events) {
    const rules = ms[0].rules_primary ?? "";
    const cli = rules.match(/\(CLI([A-Z0-9]{3})\)/)?.[1];
    const kind: TempKind | null = /maximum temperature/i.test(rules) ? "high" : /minimum temperature/i.test(rules) ? "low" : null;
    const date = eventDate(ev);
    const st = cli ? domesticByCli(cli) : undefined;
    if (!st || !kind || !date) continue;
    const [icao, , , tz] = st;
    const [start, end] = climateDayBounds(date, tz);
    if (end <= now) continue;
    const key = `${icao}:${start}`;
    let obs = obsCache.get(key);
    if (!obs) {
      obs = await metarObs(env, icao, start, now);
      obsCache.set(key, obs);
    }
    const f = buildTempFeatures(kind, now, start, end, nbh?.get(icao) ?? null, nbs.get(icao), nbp?.get(icao) ?? null, obs);
    const dist = tempDistribution(f);
    out.push({
      event_ticker: ev,
      series_ticker: ms[0].series_ticker,
      title: ms[0].title,
      close_ms: Math.max(...ms.map((m) => m.close_ms ?? 0)),
      model: TEMP_MODEL,
      dist,
      features: { ...f, station: icao, date, nbm: { nbh: nbh?.cycleMs ?? null, nbs: nbs.cycleMs, nbp: nbp?.cycleMs ?? null }, n_obs: obs.tgroup.length },
      markets: ms,
    });
  }
  return out;
}

function compactDist(d: Discrete): Discrete {
  // trim negligible tails and round for storage
  let i0 = 0,
    i1 = d.p.length - 1;
  while (i0 < i1 && d.p[i0] < 1e-5) i0++;
  while (i1 > i0 && d.p[i1] < 1e-5) i1--;
  return { v0: +(d.v0 + i0 * d.step).toFixed(4), step: d.step, p: d.p.slice(i0, i1 + 1).map((x) => +x.toFixed(5)) };
}

export interface StrikeRow {
  t: string;
  sub: string | null;
  p: number | null;
  bid: number | null;
  ask: number | null;
  qts: number | null; // when that quote was recorded
}

/** Runs all models, writes predictions and returns the strike table used by paper trading. */
export async function runPredictions(
  env: Env,
  now = Date.now(),
  which: { temp: boolean; hourly: boolean } = { temp: true, hourly: true },
): Promise<{ events: number; stored: number; rows: Array<EventPrediction & { strikes: StrikeRow[] }> }> {
  const preds = [
    ...(which.temp ? await predictTempEvents(env, now) : []),
    ...(which.temp ? await predictRainEvents(env, now) : []),
    ...(which.hourly ? await predictHourlyEvents(env, now) : []),
  ];
  const quotes: Map<string, Quote> = await latestQuotes(env, preds.flatMap((p) => p.markets.map((m) => m.ticker)), now);
  const last = await env.DB.prepare("SELECT event_ticker, ts_ms, strikes FROM latest_predictions").all<{ event_ticker: string; ts_ms: number; strikes: string }>();
  const lastBy = new Map(last.results.map((r) => [r.event_ticker, r]));
  const stmts: D1PreparedStatement[] = [];
  const rows: Array<EventPrediction & { strikes: StrikeRow[] }> = [];
  let stored = 0;
  for (const p of preds) {
    const strikes: StrikeRow[] = p.markets
      .map((m) => {
        const q = quotes.get(m.ticker);
        return { t: m.ticker, sub: m.yes_sub_title, p: priceStrike(p.dist, m), bid: q?.yes_bid ?? null, ask: q?.yes_ask ?? null, qts: q?.ts_ms ?? null };
      })
      .sort((a, b) => (a.t < b.t ? -1 : 1));
    rows.push({ ...p, strikes });
    const summary = { mean: +mean(p.dist).toFixed(3), q10: quantile(p.dist, 0.1), q50: quantile(p.dist, 0.5), q90: quantile(p.dist, 0.9) };
    const dist = JSON.stringify(compactDist(p.dist));
    const strikesJ = JSON.stringify(strikes.map((s) => ({ ...s, p: s.p === null ? null : +s.p.toFixed(4) })));
    const feats = JSON.stringify(p.features);
    // Log to history when any strike moved by >= 0.5 point or 30 min passed
    const prev = lastBy.get(p.event_ticker);
    let changed = !prev || now - prev.ts_ms >= 30 * 60_000;
    if (prev && !changed) {
      const old = new Map((JSON.parse(prev.strikes) as StrikeRow[]).map((s) => [s.t, s]));
      changed = strikes.some((s) => {
        const o = old.get(s.t);
        return !o || Math.abs((o.p ?? 0) - (s.p ?? 0)) >= 0.005 || o.bid !== s.bid || o.ask !== s.ask;
      });
    }
    // D1 writes only when something changed (rows written are metered)
    if (changed) {
      stored++;
      stmts.push(
        env.DB.prepare(
          "INSERT OR REPLACE INTO predictions (event_ticker, ts_ms, model, series_ticker, summary, dist, strikes, features) VALUES (?,?,?,?,?,?,?,?)",
        ).bind(p.event_ticker, now, p.model, p.series_ticker, JSON.stringify(summary), dist, strikesJ, feats),
      );
      stmts.push(
        env.DB.prepare(
          `INSERT OR REPLACE INTO latest_predictions (event_ticker, ts_ms, model, series_ticker, title, close_ms, summary, dist, strikes, features)
           VALUES (?,?,?,?,?,?,?,?,?,?)`,
        ).bind(p.event_ticker, now, p.model, p.series_ticker, p.title, p.close_ms, JSON.stringify(summary), dist, strikesJ, feats),
      );
    }
  }
  // Drop predictions for events that are no longer tracked or have closed
  stmts.push(
    env.DB.prepare(
      `DELETE FROM latest_predictions WHERE close_ms < ? OR series_ticker NOT IN (${TRACKED_SERIES.map(() => "?").join(",")})`,
    ).bind(now - 3600_000, ...TRACKED_SERIES),
  );
  await runBatches(env, stmts);
  return { events: preds.length, stored, rows };
}
