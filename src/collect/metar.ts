// METAR/SPECI from aviationweather.gov for the tracked series' settlement stations.
// Dedupe is against the parsed `metar` table (no extra D1 rows); every new report also goes to R2.
import { metarStations } from "../config/stations";
import { parseMetar } from "../lib/metar";
import { hashItems, runBatches, sha256Hex, writeBundle } from "../lib/raw";

const AWC = "https://aviationweather.gov/api/data/metar";

interface AwcMetar {
  icaoId: string;
  receiptTime?: string;
  obsTime: number; // unix seconds
  metarType?: string;
  rawOb: string;
  [k: string]: unknown;
}

export function metarInsert(env: Env, icao: string, obsMs: number, rawSha: string, type: string | null, raw: string, receiptMs: number | null, now: number) {
  const p = parseMetar(raw);
  return env.DB.prepare(
    `INSERT OR IGNORE INTO metar (icao, obs_ms, raw_sha, metar_type, raw, temp_c, dewp_c, wdir, wspd_kt, wgst_kt, precip_in,
      max6_c, min6_c, max24_c, min24_c, precip6_in, precip24_in, receipt_ms, first_seen_ms)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
  ).bind(icao, obsMs, rawSha, type, raw, p.temp_c, p.dewp_c, p.wdir, p.wspd_kt, p.wgst_kt, p.precip_in, p.max6_c, p.min6_c, p.max24_c, p.min24_c, p.precip6_in, p.precip24_in, receiptMs, now);
}

export async function collectMetar(env: Env, hours = 2): Promise<unknown> {
  const now = Date.now();
  const stations = metarStations();
  const all: AwcMetar[] = [];
  for (let i = 0; i < stations.length; i += 40) {
    const res = await fetch(`${AWC}?ids=${stations.slice(i, i + 40).join(",")}&format=json&hours=${hours}`, { headers: { "User-Agent": env.USER_AGENT } });
    if (!res.ok) throw new Error(`awc ${res.status}`);
    const text = await res.text();
    if (text.trim()) all.push(...(JSON.parse(text) as AwcMetar[]));
  }
  if (!all.length) return { fetched: 0, new: 0 };
  const have = await env.DB.prepare(`SELECT icao, obs_ms, raw_sha FROM metar WHERE obs_ms >= ? AND COALESCE(metar_type,'') <> 'HF'`)
    .bind(Math.min(...all.map((m) => m.obsTime * 1000)))
    .all<{ icao: string; obs_ms: number; raw_sha: string }>();
  const seen = new Set(have.results.map((r) => `${r.icao}|${r.obs_ms}|${r.raw_sha}`));
  const fresh: Array<{ m: AwcMetar; sha: string }> = [];
  for (const m of all) {
    const sha = (await sha256Hex(m.rawOb)).slice(0, 16);
    if (!seen.has(`${m.icaoId}|${m.obsTime * 1000}|${sha}`)) fresh.push({ m, sha });
  }
  if (!fresh.length) return { fetched: all.length, new: 0 };
  await writeBundle(env, "metar", await hashItems(fresh.map(({ m, sha }) => ({ key: `metar:${m.icaoId}:${m.obsTime}:${sha}`, body: m, published_ms: m.obsTime * 1000, url: AWC })), now));
  await runBatches(
    env,
    fresh.map(({ m, sha }) => metarInsert(env, m.icaoId, m.obsTime * 1000, sha, m.metarType ?? null, m.rawOb, m.receiptTime ? Date.parse(m.receiptTime) : null, now)),
  );
  return { fetched: all.length, new: fresh.length };
}
