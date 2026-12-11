// 5-minute high-frequency METARs (MADIS HFMETAR, relayed by the Iowa Environmental Mesonet) for CLI
// settlement stations. The CLI daily max/min are extremes of 5-minute averaged temperatures, which these
// reports carry in tenths of a degree C; hourly METARs alone often read the daily high 1-2 F low.
import { TWC_DOMESTIC } from "../config/stations";
import { parseMetar } from "../lib/metar";
import { archiveNew, runBatches, sha256Hex } from "../lib/raw";

const IEM = "https://mesonet.agron.iastate.edu/cgi-bin/request/asos.py";

/** CLI stations whose daily markets we model (ICAO without the K for IEM). */
export const HF_STATIONS = ["ATL", "AUS", "BOS", "DCA", "DEN", "DFW", "EWR", "HOU", "LAS", "LAX", "MDW", "MIA", "MSP", "MSY", "OKC", "PHL", "PHX", "SAN", "SAT", "SDF", "SEA", "SFO", "TTN"];

export async function collectHfMetar(env: Env): Promise<unknown> {
  const now = Date.now();
  const from = new Date(now - 3 * 3600_000);
  const to = new Date(now + 3600_000);
  const q = HF_STATIONS.map((s) => `station=${s}`).join("&");
  const url =
    `${IEM}?${q}&data=metar&year1=${from.getUTCFullYear()}&month1=${from.getUTCMonth() + 1}&day1=${from.getUTCDate()}&hour1=${from.getUTCHours()}` +
    `&year2=${to.getUTCFullYear()}&month2=${to.getUTCMonth() + 1}&day2=${to.getUTCDate()}&hour2=${to.getUTCHours()}` +
    `&tz=Etc/UTC&format=onlycomma&latlon=no&missing=M&report_type=1`;
  const res = await fetch(url, { headers: { "User-Agent": env.USER_AGENT } });
  if (!res.ok) throw new Error(`iem ${res.status}`);
  const lines = (await res.text()).split("\n").slice(1).filter(Boolean);
  const rows = lines.map((l) => {
    const [station, valid, ...rest] = l.split(",");
    return { station: `K${station}`, valid, raw: rest.join(",") };
  });
  const items = await Promise.all(
    rows.map(async (r) => ({
      key: `metar-hf:${r.station}:${r.valid}:${(await sha256Hex(r.raw)).slice(0, 16)}`,
      body: r,
      published_ms: Date.parse(r.valid.replace(" ", "T") + ":00Z"),
      url: IEM,
    })),
  );
  const fresh = await archiveNew(env, "metar-hf", items, now);
  const stmts: D1PreparedStatement[] = [];
  for (const f of fresh) {
    const r = f.body as { station: string; valid: string; raw: string };
    const p = parseMetar(r.raw);
    if (!p.temp_tenths) continue; // whole-degree body temps are too coarse for this purpose
    stmts.push(
      env.DB.prepare(
        `INSERT OR IGNORE INTO metar (icao, obs_ms, raw_sha, metar_type, raw, temp_c, dewp_c, wdir, wspd_kt, wgst_kt, precip_in,
          max6_c, min6_c, max24_c, min24_c, precip6_in, precip24_in, receipt_ms, first_seen_ms) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      ).bind(r.station, f.published_ms, (await sha256Hex(r.raw)).slice(0, 16), "HF", r.raw, p.temp_c, p.dewp_c, p.wdir, p.wspd_kt, p.wgst_kt, p.precip_in, null, null, null, null, null, null, null, now),
    );
  }
  await runBatches(env, stmts);
  return { rows: rows.length, new: fresh.length };
}
