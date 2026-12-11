// Point-in-time inputs for live predictions: only data whose first-seen time is before `now`.
import { gunzip } from "../lib/raw";
import { NbmBlock, parseBlock } from "../model/nbm";
import type { ObsInput } from "../model/tempDaily";

const nbmCache = new Map<string, { cycleMs: number; firstSeen: number; blocks: Record<string, string> }>();

export interface NbmSet {
  cycleMs: number;
  firstSeen: number;
  get(station: string): NbmBlock | null;
}

export async function latestNbm(env: Env, product: string, now: number): Promise<NbmSet | null> {
  const row = await env.DB.prepare(
    "SELECT cycle_ms, r2_key, first_seen_ms FROM nbm_files WHERE product=? AND first_seen_ms <= ? ORDER BY cycle_ms DESC LIMIT 1",
  )
    .bind(product, now)
    .first<{ cycle_ms: number; r2_key: string; first_seen_ms: number }>();
  if (!row) return null;
  let doc = nbmCache.get(row.r2_key);
  if (!doc) {
    const obj = await env.RAW.get(row.r2_key);
    if (!obj) return null;
    const j = JSON.parse(await gunzip(await obj.arrayBuffer()));
    doc = { cycleMs: row.cycle_ms, firstSeen: row.first_seen_ms, blocks: j.blocks };
    if (nbmCache.size > 20) nbmCache.clear();
    nbmCache.set(row.r2_key, doc);
  }
  const parsed = new Map<string, NbmBlock | null>();
  const d = doc;
  return {
    cycleMs: d.cycleMs,
    firstSeen: d.firstSeen,
    get(station: string) {
      if (!parsed.has(station)) parsed.set(station, d.blocks[station] ? parseBlock(d.blocks[station]) : null);
      return parsed.get(station) ?? null;
    },
  };
}

/** METAR temperatures and 6-h extremes for a station between [from, now), as first seen before now.
 * Matches the training data: routine/special METARs only (no 5-minute HF rows) and only T-group (tenths)
 * temperatures, since the model's gap table treats the observed max as a lower bound of the CLI value. */
export async function metarObs(env: Env, icao: string, fromMs: number, now: number): Promise<ObsInput> {
  const r = await env.DB.prepare(
    `SELECT obs_ms, temp_c, max6_c, min6_c, raw FROM metar WHERE icao=? AND obs_ms >= ? AND obs_ms < ? AND first_seen_ms <= ?
     AND COALESCE(metar_type, '') <> 'HF' ORDER BY obs_ms`,
  )
    .bind(icao, fromMs, now, now)
    .all<{ obs_ms: number; temp_c: number | null; max6_c: number | null; min6_c: number | null; raw: string }>();
  const out: ObsInput = { tgroup: [], max6: [], min6: [] };
  for (const m of r.results) {
    if (m.temp_c !== null && /\sT[01]\d{3}[01]\d{3}\b/.test(m.raw)) out.tgroup.push([m.obs_ms, m.temp_c]);
    if (m.max6_c !== null) out.max6.push([m.obs_ms, m.max6_c]);
    if (m.min6_c !== null) out.min6.push([m.obs_ms, m.min6_c]);
  }
  return out;
}
