// NWS CLI products straight from api.weather.gov, for the stations Kalshi settles on.
import { CLI_STATIONS } from "../config/tracked";
import { parseCli } from "../lib/cli";
import { hashItems, runBatches, writeBundle } from "../lib/raw";

const NWS = "https://api.weather.gov";

export async function collectCli(env: Env): Promise<unknown> {
  const now = Date.now();
  const wanted = new Set<string>(CLI_STATIONS);
  const headers = { "User-Agent": env.USER_AGENT, Accept: "application/ld+json" };
  const list = await fetch(`${NWS}/products?type=CLI&limit=200`, { headers });
  if (!list.ok) throw new Error(`nws list ${list.status}`);
  const graph: Array<{ id: string; issuanceTime: string; issuingOffice: string }> = (await list.json<any>())["@graph"] ?? [];
  // Products we already have
  const ids = graph.map((g) => g.id);
  const known = new Set<string>();
  for (let i = 0; i < ids.length; i += 90) {
    const part = ids.slice(i, i + 90);
    const r = await env.DB.prepare(`SELECT product_id FROM cli_products WHERE product_id IN (${part.map(() => "?").join(",")})`)
      .bind(...part)
      .all<{ product_id: string }>();
    for (const row of r.results) known.add(row.product_id);
  }
  // Ids of products we fetched but which were for other stations (skip next time)
  const skipKey = "cli_skip";
  const skipRow = await env.DB.prepare("SELECT value FROM settings WHERE key=?").bind(skipKey).first<{ value: string }>();
  const skip = new Set<string>(skipRow ? JSON.parse(skipRow.value) : []);
  const todo = graph.filter((g) => !known.has(g.id) && !skip.has(g.id)).slice(0, 60);
  let stored = 0;
  const stmts: D1PreparedStatement[] = [];
  for (const g of todo) {
    const res = await fetch(`${NWS}/products/${g.id}`, { headers });
    if (!res.ok) continue;
    const prod = await res.json<any>();
    const text: string = prod.productText ?? "";
    const p = parseCli(text);
    if (!p.cli_id || !wanted.has(p.cli_id)) {
      skip.add(g.id);
      continue;
    }
    await writeBundle(env, "nws-cli", await hashItems([{ key: `cli:${g.id}`, body: prod, published_ms: Date.parse(g.issuanceTime), url: `${NWS}/products/${g.id}` }], now));
    stmts.push(
      env.DB.prepare(
        `INSERT OR IGNORE INTO cli_products (product_id, cli_id, wfo, issued_ms, climate_date, high_f, low_f, precip_in, precip_trace,
           snow_in, snow_trace, max_wind_mph, max_gust_mph, is_correction, text, first_seen_ms) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      ).bind(
        g.id,
        p.cli_id,
        g.issuingOffice,
        Date.parse(g.issuanceTime),
        p.climate_date,
        p.high_f,
        p.low_f,
        p.precip_in,
        p.precip_trace ? 1 : 0,
        p.snow_in,
        p.snow_trace ? 1 : 0,
        p.max_wind_mph,
        p.max_gust_mph,
        p.is_correction ? 1 : 0,
        text,
        now,
      ),
    );
    stored++;
  }
  await runBatches(env, stmts);
  const keep = [...skip].slice(-3000);
  await env.DB.prepare("INSERT OR REPLACE INTO settings (key, value, updated_ms) VALUES (?,?,?)").bind(skipKey, JSON.stringify(keep), now).run();
  return { listed: graph.length, fetched: todo.length, stored };
}
