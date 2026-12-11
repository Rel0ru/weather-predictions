// 5-minute high-frequency METARs (MADIS HFMETAR, relayed by the Iowa Environmental Mesonet) for the
// tracked series' CLI stations. All reports go to R2; D1 keeps only reports with a precipitation group,
// which is what the rain model reads (rain observed today). Dedupe uses a per-station cursor (one D1 write).
import { keptIcaos } from "../config/stations";
import { getCursor, setState } from "../lib/state";
import { hashItems, runBatches, sha256Hex, writeBundle } from "../lib/raw";
import { parseMetar } from "../lib/metar";
import { metarInsert } from "./metar";

const IEM = "https://mesonet.agron.iastate.edu/cgi-bin/request/asos.py";

export async function collectHfMetar(env: Env): Promise<unknown> {
  const now = Date.now();
  const cursor = await getCursor<Record<string, number>>(env, "metar_hf_cursor", {});
  const from = new Date(now - 2 * 3600_000);
  const to = new Date(now + 3600_000);
  const q = keptIcaos()
    .map((s) => `station=${s.replace(/^K/, "")}`)
    .join("&");
  const url =
    `${IEM}?${q}&data=metar&year1=${from.getUTCFullYear()}&month1=${from.getUTCMonth() + 1}&day1=${from.getUTCDate()}&hour1=${from.getUTCHours()}` +
    `&year2=${to.getUTCFullYear()}&month2=${to.getUTCMonth() + 1}&day2=${to.getUTCDate()}&hour2=${to.getUTCHours()}` +
    `&tz=Etc/UTC&format=onlycomma&latlon=no&missing=M&report_type=1`;
  const res = await fetch(url, { headers: { "User-Agent": env.USER_AGENT } });
  if (!res.ok) throw new Error(`iem ${res.status}`);
  const rows = (await res.text())
    .split("\n")
    .slice(1)
    .filter(Boolean)
    .map((l) => {
      const [station, valid, ...rest] = l.split(",");
      return { station: `K${station}`, valid, raw: rest.join(","), obs_ms: Date.parse(valid.replace(" ", "T") + ":00Z") };
    })
    .filter((r) => Number.isFinite(r.obs_ms) && r.obs_ms > (cursor[r.station] ?? 0));
  if (!rows.length) return { new: 0 };
  await writeBundle(env, "metar-hf", await hashItems(rows.map((r) => ({ key: `metar-hf:${r.station}:${r.obs_ms}`, body: r, published_ms: r.obs_ms, url: IEM })), now));
  const stmts: D1PreparedStatement[] = [];
  for (const r of rows) {
    if (parseMetar(r.raw).precip_in === null) continue;
    stmts.push(metarInsert(env, r.station, r.obs_ms, (await sha256Hex(r.raw)).slice(0, 16), "HF", r.raw, null, now));
  }
  await runBatches(env, stmts);
  for (const r of rows) cursor[r.station] = Math.max(cursor[r.station] ?? 0, r.obs_ms);
  await setState(env, "metar_hf_cursor", { ok: true, cursor });
  return { new: rows.length, with_precip: stmts.length };
}
