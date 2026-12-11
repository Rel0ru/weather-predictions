// The Weather Company climate portal (weather.com/kalshi) — the named settlement source for most
// Kalshi weather series. We record every distinct version of every station-day and its report history.
import { archiveNew, runBatches } from "../lib/raw";
import { addDays, localDate } from "../lib/time";

const BASE = "https://weather.com/kalshi/api";

async function getJson(env: Env, path: string): Promise<any> {
  const res = await fetch(BASE + path, { headers: { "User-Agent": env.USER_AGENT, Accept: "application/json" } });
  if (!res.ok) throw new Error(`twc ${res.status} ${path}`);
  return await res.json();
}

function num(v: unknown): { value: number | null; trace: number } {
  if (v === null || v === undefined || v === "" || v === "M") return { value: null, trace: 0 };
  if (v === "T" || v === "t") return { value: 0, trace: 1 };
  if (typeof v === "object" && v && "value" in (v as any)) {
    const o = v as { value: number | null; trace?: boolean };
    return { value: o.value, trace: o.trace ? 1 : 0 };
  }
  const n = typeof v === "number" ? v : parseFloat(String(v));
  return { value: Number.isFinite(n) ? n : null, trace: 0 };
}

export async function collectTwc(env: Env, opts: { deep?: boolean } = {}): Promise<unknown> {
  const now = Date.now();
  const today = localDate(now, "America/New_York");
  const dates = [today, addDays(today, -1)];
  if (opts.deep) dates.push(addDays(today, -2), addDays(today, -3));
  const stats: Record<string, number> = {};
  const changed: Array<{ icao: string; date: string }> = [];

  for (const date of dates) {
    // Domestic (NWS CLI relayed by TWC)
    const prim = await getJson(env, `/climate/primary?date=${date}`);
    const items = (prim.results ?? []).map((r: any) => {
      const { fetchedAt, ...rest } = r;
      return { key: `twc:primary:${r.station.icao}:${date}`, body: rest, url: `/climate/primary?date=${date}`, published_ms: r.lastUpdated ? Date.parse(r.lastUpdated) : null };
    });
    const fresh = await archiveNew(env, "twc", items, now);
    const stmts: D1PreparedStatement[] = [];
    for (const f of fresh) {
      const r = f.body as any;
      const d = r.data ?? {};
      const pr = num(d.precipitation);
      const sn = num(d.snowfall);
      stmts.push(
        env.DB.prepare(
          `INSERT OR IGNORE INTO twc_daily (icao, date, scope, sha256, status, max_t, min_t, precip, precip_trace, snow, snow_trace, last_updated_ms, body, first_seen_ms)
           VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
        ).bind(
          r.station.icao,
          date,
          "primary",
          f.sha256,
          r.status ?? null,
          num(d.maxTemp).value,
          num(d.minTemp).value,
          pr.value,
          pr.trace,
          sn.value,
          sn.trace,
          r.lastUpdated ? Date.parse(r.lastUpdated) : null,
          JSON.stringify(r),
          now,
        ),
      );
      if (r.data) changed.push({ icao: r.station.icao, date });
    }
    // International (TWC METAR-derived daily max/min in °C)
    const intl = await getJson(env, `/climate/international?date=${date}`);
    const iitems = (intl.results ?? []).map((r: any) => {
      const { fetchedAt, ...rest } = r;
      return { key: `twc:intl:${r.icao}:${date}`, body: rest, url: `/climate/international?date=${date}` };
    });
    const ifresh = await archiveNew(env, "twc", iitems, now);
    for (const f of ifresh) {
      const r = f.body as any;
      const pr = num(r.precip);
      stmts.push(
        env.DB.prepare(
          `INSERT OR IGNORE INTO twc_daily (icao, date, scope, sha256, status, max_t, min_t, precip, precip_trace, snow, snow_trace, last_updated_ms, body, first_seen_ms)
           VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
        ).bind(r.icao, date, "international", f.sha256, r.status ?? null, num(r.maxTemp).value, num(r.minTemp).value, pr.value, pr.trace, null, 0, null, JSON.stringify(r), now),
      );
    }
    await runBatches(env, stmts);
    stats[`primary_${date}`] = fresh.length;
    stats[`intl_${date}`] = ifresh.length;
  }

  // Report history (preliminary/official timeline with issue and receipt times) for station-days that changed.
  let hist = 0;
  for (const c of changed.slice(0, 25)) {
    try {
      const h = await getJson(env, `/climate/primary/history?icao=${c.icao}&date=${c.date}`);
      const f = await archiveNew(env, "twc", [{ key: `twc:history:${c.icao}:${c.date}`, body: h, url: "/climate/primary/history" }], now);
      hist += f.length;
    } catch {}
  }
  stats.history = hist;
  return stats;
}

/** Weekly average temperature tables (KXAVGT* weekly series). */
export async function collectTwcWeekly(env: Env): Promise<unknown> {
  const now = Date.now();
  const today = localDate(now, "America/New_York");
  const dow = new Date(today + "T12:00:00Z").getUTCDay(); // 0=Sun
  const monday = addDays(today, -((dow + 6) % 7));
  const out: Record<string, number> = {};
  for (const ws of [monday, addDays(monday, -7)]) {
    for (const scope of ["primary", "international"]) {
      const j = await getJson(env, `/metar?${scope}=true&weekStart=${ws}`);
      const f = await archiveNew(env, "twc", [{ key: `twc:weekly:${scope}:${ws}`, body: j, url: `/metar?${scope}=true` }], now);
      out[`${scope}_${ws}`] = f.length;
    }
  }
  return out;
}
