// Kalshi weather index (settlement source for the hourly series): per-minute values for the four
// cities behind KXTEMPNYCHS / KXTEMPMIAH / KXTEMPLAXHS / KXTEMPCHIHS.
// R2 gets every new or changed minute (with per-station readings and our arrival time). D1 gets one row per
// minute once a value exists, plus an update if it changes; `value_seen_ms` is when the value first arrived.
import { INDEX_CITIES } from "../config/tracked";
import { archiveNew, hashItems, runBatches, writeBundle } from "../lib/raw";
import { kalshiGet } from "../lib/kalshi";

export { INDEX_CITIES };

interface IndexPoint {
  t: number;
  v?: number;
  status: string;
  contributors?: number;
  receipt_basis?: string;
  stations?: unknown[];
}

export async function collectWeatherIndex(env: Env): Promise<unknown> {
  const now = Date.now();
  const stats: Record<string, number> = {};
  for (const city of INDEX_CITIES) {
    let res: { city: string; config_version?: string; timeseries: IndexPoint[] };
    try {
      res = await kalshiGet(env, `/live_data/weather/${city}?last_sec=1200&detailed=true`);
    } catch {
      stats[`${city}_error`] = 1;
      continue;
    }
    const pts = res.timeseries ?? [];
    if (!pts.length) continue;
    const have = await env.DB.prepare("SELECT t_ms, v, status FROM index_points WHERE city=? AND t_ms >= ?")
      .bind(city, Math.min(...pts.map((p) => p.t)))
      .all<{ t_ms: number; v: number | null; status: string }>();
    const known = new Map(have.results.map((r) => [r.t_ms, r]));
    const newestKnown = have.results.reduce((m, r) => Math.max(m, r.t_ms), 0);
    const changed = pts.filter((p) => {
      const k = known.get(p.t);
      if (p.v === undefined || p.v === null) return p.t > newestKnown; // incomplete minute: archive, no D1 row
      return !k || k.v !== p.v || k.status !== p.status;
    });
    if (!changed.length) continue;
    const items = await hashItems(
      changed.map((p) => ({ key: `index:${city}:${p.t}`, body: { ...p, config_version: res.config_version ?? null }, published_ms: p.t, url: `/live_data/weather/${city}` })),
      now,
    );
    await writeBundle(env, "kalshi-index", items);
    const stmts = changed
      .filter((p) => p.v !== undefined && p.v !== null)
      .map((p) =>
        env.DB.prepare(
          `INSERT INTO index_points (city, t_ms, v, status, contributors, receipt_basis, first_seen_ms, value_seen_ms) VALUES (?,?,?,?,?,?,?,?)
           ON CONFLICT(city, t_ms) DO UPDATE SET v=excluded.v, status=excluded.status, contributors=excluded.contributors,
             receipt_basis=excluded.receipt_basis, value_seen_ms=COALESCE(index_points.value_seen_ms, excluded.value_seen_ms)`,
        ).bind(city, p.t, p.v, p.status, p.contributors ?? null, p.receipt_basis ?? null, now, now),
      );
    await runBatches(env, stmts);
    stats[city] = stmts.length;
  }
  return stats;
}

export async function collectIndexCalibrations(env: Env): Promise<unknown> {
  const now = Date.now();
  let n = 0;
  for (const city of INDEX_CITIES) {
    const res = await kalshiGet<{ calibrations: Array<Record<string, any>> }>(env, `/live_data/weather/${city}/calibrations`);
    const items = (res.calibrations ?? []).map((c) => ({ key: `index-cal:${city}:${c.config_version}`, body: c, published_ms: c.published_at_ms ?? c.effective_at_ms ?? null }));
    const fresh = await archiveNew(env, "kalshi-index-cal", items, now);
    await runBatches(
      env,
      fresh.map((f) => {
        const c = f.body as Record<string, any>;
        return env.DB.prepare(
          "INSERT OR REPLACE INTO index_calibrations (city, config_version, effective_ms, published_ms, body, first_seen_ms) VALUES (?,?,?,?,?,?)",
        ).bind(city, c.config_version, c.effective_at_ms, c.published_at_ms ?? null, JSON.stringify(c), now);
      }),
    );
    n += fresh.length;
  }
  return { new_versions: n };
}
