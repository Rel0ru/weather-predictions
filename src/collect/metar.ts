// METAR/SPECI from aviationweather.gov for settlement, index-member and context stations.
import { metarStations } from "../config/stations";
import { parseMetar } from "../lib/metar";
import { archiveNew, runBatches, sha256Hex } from "../lib/raw";

const AWC = "https://aviationweather.gov/api/data/metar";

interface AwcMetar {
  icaoId: string;
  receiptTime?: string;
  obsTime: number; // unix seconds
  metarType?: string;
  rawOb: string;
  [k: string]: unknown;
}

export async function collectMetar(env: Env, hours = 2): Promise<unknown> {
  const now = Date.now();
  const stations = metarStations();
  const all: AwcMetar[] = [];
  for (let i = 0; i < stations.length; i += 40) {
    const ids = stations.slice(i, i + 40).join(",");
    const res = await fetch(`${AWC}?ids=${ids}&format=json&hours=${hours}`, { headers: { "User-Agent": env.USER_AGENT } });
    if (!res.ok) throw new Error(`awc ${res.status}`);
    const text = await res.text();
    if (!text.trim()) continue;
    all.push(...(JSON.parse(text) as AwcMetar[]));
  }
  const items = await Promise.all(
    all.map(async (m) => ({
      key: `metar:${m.icaoId}:${m.obsTime}:${(await sha256Hex(m.rawOb)).slice(0, 16)}`,
      body: m,
      published_ms: m.obsTime * 1000,
      url: AWC,
    })),
  );
  const fresh = await archiveNew(env, "metar", items, now);
  const stmts: D1PreparedStatement[] = [];
  for (const f of fresh) {
    const m = f.body as AwcMetar;
    const p = parseMetar(m.rawOb);
    const rawSha = (await sha256Hex(m.rawOb)).slice(0, 16);
    stmts.push(
      env.DB.prepare(
        `INSERT OR IGNORE INTO metar (icao, obs_ms, raw_sha, metar_type, raw, temp_c, dewp_c, wdir, wspd_kt, wgst_kt, precip_in,
          max6_c, min6_c, max24_c, min24_c, precip6_in, precip24_in, receipt_ms, first_seen_ms)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      ).bind(
        m.icaoId,
        m.obsTime * 1000,
        rawSha,
        m.metarType ?? null,
        m.rawOb,
        p.temp_c,
        p.dewp_c,
        p.wdir,
        p.wspd_kt,
        p.wgst_kt,
        p.precip_in,
        p.max6_c,
        p.min6_c,
        p.max24_c,
        p.min24_c,
        p.precip6_in,
        p.precip24_in,
        m.receiptTime ? Date.parse(m.receiptTime) : null,
        now,
      ),
    );
  }
  await runBatches(env, stmts);
  return { fetched: all.length, new: fresh.length };
}
