// Kalshi weather index (settlement source for the KXTEMP*HS hourly series): per-minute values per city.
import { archiveNew, runBatches } from "../lib/raw";
import { kalshiGet } from "../lib/kalshi";

export const INDEX_CITIES = [
  "miami",
  "dfw",
  "houston",
  "phl-delaware-valley",
  "puget-sound",
  "sf-bay",
  "greater-boston",
  "southeast-michigan",
  "kansas-city",
  "minneapolis-st-paul",
  "nyc",
  "chicago",
  "la-coastal",
] as const;

interface IndexPoint {
  t: number;
  v?: number;
  status: string;
  contributors?: number;
  receipt_basis?: string;
  stations?: Array<{
    station_id: string;
    code: string;
    source?: string;
    temp_f?: number;
    obs_time_ms?: number;
    received_at_ms?: number;
    primary_code?: string;
  }>;
}

export async function collectWeatherIndex(env: Env): Promise<unknown> {
  const now = Date.now();
  const stats: Record<string, number> = {};
  for (const city of INDEX_CITIES) {
    let res: { city: string; config_version?: string; timeseries: IndexPoint[] };
    try {
      res = await kalshiGet(env, `/live_data/weather/${city}?last_sec=1200&detailed=true`);
    } catch (e) {
      stats[`${city}_error`] = 1;
      continue;
    }
    const pts = res.timeseries ?? [];
    if (!pts.length) continue;
    const items = pts.map((p) => ({
      key: `index:${city}:${p.t}`,
      body: { ...p, config_version: res.config_version ?? null },
      published_ms: p.t,
      url: `/live_data/weather/${city}`,
    }));
    const fresh = await archiveNew(env, "kalshi-index", items, now);
    if (!fresh.length) continue;
    const stmts: D1PreparedStatement[] = [];
    for (const f of fresh) {
      const p = f.body as IndexPoint & { config_version: string | null };
      stmts.push(
        env.DB.prepare(
          `INSERT INTO index_points (city, t_ms, v, status, contributors, receipt_basis, first_seen_ms, value_seen_ms) VALUES (?,?,?,?,?,?,?,?)
           ON CONFLICT(city, t_ms) DO UPDATE SET v=excluded.v, status=excluded.status, contributors=excluded.contributors,
             receipt_basis=excluded.receipt_basis, value_seen_ms=COALESCE(index_points.value_seen_ms, excluded.value_seen_ms)`,
        ).bind(city, p.t, p.v ?? null, p.status, p.contributors ?? null, p.receipt_basis ?? null, now, p.v === undefined || p.v === null ? null : now),
      );
      stmts.push(
        env.DB.prepare("INSERT INTO index_revisions (city, t_ms, v, status, contributors, seen_ms) VALUES (?,?,?,?,?,?)").bind(
          city,
          p.t,
          p.v ?? null,
          p.status,
          p.contributors ?? null,
          now,
        ),
      );
      for (const s of p.stations ?? []) {
        stmts.push(
          env.DB.prepare(
            `INSERT INTO index_station_readings (city, t_ms, station_id, code, source, temp_f, obs_ms, received_ms, first_seen_ms) VALUES (?,?,?,?,?,?,?,?,?)
             ON CONFLICT(city, t_ms, station_id) DO UPDATE SET code=excluded.code, source=excluded.source, temp_f=excluded.temp_f,
               obs_ms=excluded.obs_ms, received_ms=excluded.received_ms`,
          ).bind(city, p.t, s.station_id, s.code, s.source ?? null, s.temp_f ?? null, s.obs_time_ms ?? null, s.received_at_ms ?? null, now),
        );
      }
    }
    await runBatches(env, stmts);
    stats[city] = fresh.length;
  }
  return stats;
}

export async function collectIndexCalibrations(env: Env): Promise<unknown> {
  const now = Date.now();
  let n = 0;
  for (const city of INDEX_CITIES) {
    const res = await kalshiGet<{ calibrations: Array<Record<string, any>> }>(env, `/live_data/weather/${city}/calibrations`);
    const items = (res.calibrations ?? []).map((c) => ({
      key: `index-cal:${city}:${c.config_version}`,
      body: c,
      published_ms: c.published_at_ms ?? c.effective_at_ms ?? null,
    }));
    const fresh = await archiveNew(env, "kalshi-index-cal", items, now);
    const stmts = fresh.map((f) => {
      const c = f.body as Record<string, any>;
      return env.DB.prepare(
        "INSERT OR REPLACE INTO index_calibrations (city, config_version, effective_ms, published_ms, body, first_seen_ms) VALUES (?,?,?,?,?,?)",
      ).bind(city, c.config_version, c.effective_at_ms, c.published_at_ms ?? null, JSON.stringify(c), now);
    });
    await runBatches(env, stmts);
    n += fresh.length;
  }
  return { new_versions: n };
}
