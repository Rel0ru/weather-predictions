import { authorized } from "./auth";
import { runSchedule } from "../schedule";
import { ago, cents, distBars, esc, layout, pct } from "./pages";
import { getRisk, setRisk, takerFee } from "../trading/risk";
import { performance } from "./performance";
import { runPredictions } from "../engine/predict";
import { hourlySkips } from "../engine/predictHourly";
import { openEvents } from "../engine/markets";

function json(data: unknown, status = 200, extra: Record<string, string> = {}) {
  return new Response(JSON.stringify(data, null, 2), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", ...extra },
  });
}

function html(body: string, extra: Record<string, string> = {}) {
  return new Response(body, { headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store", ...extra } });
}

export async function health(env: Env) {
  const collectors = await env.DB.prepare("SELECT name, last_run_ms, last_ok_ms, last_error, stats FROM collector_state ORDER BY name").all();
  const stub = env.KALSHI_STREAM.get(env.KALSHI_STREAM.idFromName("main"));
  const stream = await stub.fetch("https://do/status").then((r) => r.json()).catch((e) => ({ error: String(e) }));
  const counts: Record<string, number> = {};
  for (const t of ["index_points", "metar", "twc_daily", "cli_products", "nbm_files", "markets", "quotes", "trades", "rfq_markets", "predictions", "paper_orders", "raw_items", "raw_bundles"]) {
    const r = await env.DB.prepare(`SELECT COUNT(*) AS n FROM ${t}`).first<{ n: number }>();
    counts[t] = r?.n ?? 0;
  }
  return { now: Date.now(), collectors: collectors.results, stream, counts };
}

export async function handleHttp(req: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
  const url = new URL(req.url);
  if (url.pathname === "/robots.txt") return new Response("User-agent: *\nDisallow: /\n");
  const auth = authorized(req, env);
  if (!auth.ok) return new Response("Unauthorized. Open this page once with ?key=<token>.", { status: 401 });
  const extra: Record<string, string> = auth.setCookie ? { "Set-Cookie": auth.setCookie } : {};

  switch (url.pathname) {
    case "/api/health":
      return json(await health(env), 200, extra);
    case "/api/run":
      if (req.method !== "POST") break;
      ctx.waitUntil(runSchedule(env, Number(url.searchParams.get("t")) || Date.now()));
      return json({ started: true }, 202, extra);
    case "/api/debug/predict": {
      const now = Date.now();
      const ev = await openEvents(env, ["KXTEMPNYCHS", "KXHIGH%", "KXLOW%"], now);
      const res = await runPredictions(env, now, { temp: url.searchParams.get("temp") === "1", hourly: true });
      return json({ open_events: [...ev.keys()].slice(0, 20), n_open: ev.size, events: res.events, stored: res.stored, hourlySkips }, 200, extra);
    }
    case "/api/predictions":
      return json((await env.DB.prepare("SELECT * FROM latest_predictions ORDER BY close_ms").all()).results, 200, extra);
    case "/api/risk":
      if (req.method === "POST") {
        const patch = (await req.json()) as Record<string, unknown>;
        return json(await setRisk(env, patch), 200, extra);
      }
      return json(await getRisk(env), 200, extra);
    case "/":
      return html(await marketsPage(env, url), extra);
    case "/performance":
      return html(layout("Performance", "/performance", await performance(env, url)), extra);
    case "/paper":
      return html(await paperPage(env), extra);
    case "/kill":
      if (req.method === "POST") {
        const on = url.searchParams.get("on") !== "0";
        await setRisk(env, { kill_switch: on });
        return new Response(null, { status: 303, headers: { Location: "/paper", ...extra } });
      }
      break;
    case "/status":
      return html(statusPage(await health(env)), extra);
  }
  return json({ error: "not found" }, 404, extra);
}

interface LatestRow {
  event_ticker: string;
  ts_ms: number;
  model: string;
  series_ticker: string;
  title: string | null;
  close_ms: number | null;
  summary: string;
  dist: string;
  strikes: string;
  features: string;
}

const FAMILIES: Array<[string, string, (s: string) => boolean]> = [
  ["all", "All", () => true],
  ["high", "Daily high", (s) => s.startsWith("KXHIGH")],
  ["low", "Daily low", (s) => s.startsWith("KXLOW")],
  ["hourly", "Hourly", (s) => s.startsWith("KXTEMP")],
  ["rain", "Rain", (s) => s.startsWith("KXRAIN")],
  ["edge", "Edge ≥ 5¢", () => true],
];

async function marketsPage(env: Env, url: URL): Promise<string> {
  const fam = url.searchParams.get("f") ?? "all";
  const rows = (await env.DB.prepare("SELECT * FROM latest_predictions WHERE close_ms > ? ORDER BY close_ms, event_ticker").bind(Date.now()).all<LatestRow>()).results;
  const filt = FAMILIES.find((f) => f[0] === fam) ?? FAMILIES[0];
  const chips = FAMILIES.map(([k, n]) => `<a href="/?f=${k}" class="${k === fam ? "on" : ""}">${n}</a>`).join("");
  const cards: string[] = [];
  for (const r of rows) {
    if (!filt[2](r.series_ticker)) continue;
    const strikes = JSON.parse(r.strikes) as Array<{ t: string; sub: string | null; p: number | null; bid: number | null; ask: number | null }>;
    const f = JSON.parse(r.features) as Record<string, any>;
    const sm = JSON.parse(r.summary) as { mean: number; q10: number; q50: number; q90: number };
    const hourly = r.model.startsWith("hourly");
    const rain = r.model.startsWith("rain");
    let best = 0;
    const trs = strikes
      .map((s) => {
        const p = s.p;
        let edge: number | null = null;
        let side = "";
        if (p !== null && s.ask !== null && s.ask > 0 && s.ask < 1) {
          const e = p - s.ask - takerFee(s.ask, 10) / 10;
          if (e > (edge ?? -9)) (edge = e), (side = "YES");
        }
        if (p !== null && s.bid !== null && s.bid > 0 && s.bid < 1) {
          const e = s.bid - p - takerFee(1 - s.bid, 10) / 10;
          if (e > (edge ?? -9)) (edge = e), (side = "NO");
        }
        if (edge !== null) best = Math.max(best, edge);
        const ecls = edge !== null && edge >= 0.05 ? "pos" : edge !== null && edge > 0 ? "" : "mut";
        return `<tr><td>${esc(s.sub ?? s.t)}</td><td><b>${pct(p)}</b></td><td>${cents(s.bid)}</td><td>${cents(s.ask)}</td><td class="${ecls}">${edge !== null && edge > 0 ? `${side} +${Math.round(edge * 100)}` : "–"}</td></tr>`;
      })
      .join("");
    if (fam === "edge" && best < 0.05) continue;
    const unit = "°";
    const inputs = rain
      ? `${f.station} · NBM ${f.nbm?.nbs ? new Date(f.nbm.nbs).toISOString().slice(11, 13) + "z" : "–"} · ${f.so_far >= 0.01 ? `rain observed today (${f.so_far.toFixed(2)}")` : "no rain observed yet"} · max hourly PoP ${Math.max(0, ...(f.p01 ?? []))}%`
      : hourly
      ? `index now ${f.it?.toFixed?.(2)}° (${ago(f.index_t)}), ${Math.round(f.lead_min)} min to the hour`
      : `${f.station} · NBM ${f.nbm?.nbs ? new Date(f.nbm.nbs).toISOString().slice(11, 13) + "z" : "–"} · ${
          f.obs_extreme_f !== null && f.obs_extreme_f !== undefined ? `observed ${f.kind === "high" ? "max" : "min"} so far ${Math.round(f.obs_extreme_f)}°` : "day not started"
        }${f.txn !== null && f.txn !== undefined ? ` · NBM ${f.kind === "high" ? "max" : "min"} ${f.txn}°` : ""}`;
    cards.push(`<div class="card"><div class="head"><h3>${esc(r.title ?? r.event_ticker)}</h3><span class="meta">closes ${new Date(r.close_ms ?? 0).toISOString().slice(5, 16).replace("T", " ")}Z · updated ${ago(r.ts_ms)}</span></div>
<div class="meta">${esc(r.event_ticker)} · ${inputs} ${rain ? "" : `· median ${hourly ? sm.q50.toFixed(2) : sm.q50}${unit}, 80% range ${hourly ? sm.q10.toFixed(2) : sm.q10}–${hourly ? sm.q90.toFixed(2) : sm.q90}${unit}`}</div>
${rain ? "" : distBars(JSON.parse(r.dist), unit)}
<div class="scroll"><table><tr><th>Strike</th><th>Model %</th><th>Bid</th><th>Ask</th><th>Edge ¢</th></tr>${trs}</table></div></div>`);
  }
  const body = `<div class="filters">${chips}</div>
<p class="meta">Model probability that each contract settles YES, next to Kalshi's best bid and ask (cents). Edge is the model's expected value per contract after the taker fee, on the better side. ${cards.length} events.</p>
${cards.join("") || '<div class="card">No open events with predictions yet.</div>'}`;
  return layout("Markets", "/", body);
}

async function paperPage(env: Env): Promise<string> {
  const risk = await getRisk(env);
  const tot = await env.DB.prepare(
    `SELECT COUNT(*) n, SUM(CASE WHEN result IS NOT NULL THEN 1 ELSE 0 END) settled, COALESCE(SUM(pnl),0) pnl,
            COALESCE(SUM(CASE WHEN result IS NULL THEN price*count+fee ELSE 0 END),0) open_cost,
            COALESCE(SUM(price*count+fee),0) staked
     FROM paper_orders WHERE status='filled'`,
  ).first<{ n: number; settled: number; pnl: number; open_cost: number; staked: number }>();
  const rej = await env.DB.prepare("SELECT reason, COUNT(*) n FROM paper_orders WHERE status='rejected' GROUP BY reason ORDER BY n DESC").all<{ reason: string; n: number }>();
  const recent = await env.DB.prepare("SELECT * FROM paper_orders WHERE status='filled' ORDER BY ts_ms DESC LIMIT 60").all<any>();
  const kpi = `<div class="kpi"><div><b>${tot?.n ?? 0}</b><span>paper orders</span></div><div><b>${tot?.settled ?? 0}</b><span>settled</span></div>
<div><b class="${(tot?.pnl ?? 0) >= 0 ? "pos" : "neg"}">$${(tot?.pnl ?? 0).toFixed(2)}</b><span>realized P&amp;L</span></div><div><b>$${(tot?.open_cost ?? 0).toFixed(2)}</b><span>open exposure</span></div></div>`;
  const rows = recent.results
    .map(
      (o) =>
        `<tr><td>${esc(o.ticker)}</td><td>${o.side.toUpperCase()}</td><td>${cents(o.price)}</td><td>${o.count}</td><td>${pct(o.model_p)}</td><td>${(o.edge * 100).toFixed(0)}</td><td class="${o.pnl > 0 ? "pos" : o.pnl < 0 ? "neg" : "mut"}">${o.pnl === null ? "open" : o.pnl.toFixed(2)}</td><td class="hide-s">${new Date(o.ts_ms).toISOString().slice(5, 16).replace("T", " ")}</td></tr>`,
    )
    .join("");
  const limits = `<div class="card"><div class="head"><h3>Limits</h3><form method="post" action="/kill?on=${risk.kill_switch ? 0 : 1}"><button>${risk.kill_switch ? "Turn kill switch OFF" : "Turn kill switch ON"}</button></form></div>
<div class="meta">Kill switch: <b>${risk.kill_switch ? "ON (no new orders)" : "off"}</b> · Live trading: <b>disabled</b> (simulation only) · per order $${risk.max_order_dollars} · per event $${risk.max_event_exposure} · total $${risk.max_total_exposure} · daily loss $${risk.max_daily_loss} · min edge ${Math.round(risk.min_edge * 100)}¢ after fees</div>
<div class="meta">Blocked by limits: ${rej.results.map((r) => `${esc(r.reason)} ${r.n}`).join(" · ") || "none"}</div></div>`;
  const body = `${kpi}${limits}<div class="card"><h3>Recent paper orders</h3><div class="scroll"><table><tr><th>Market</th><th>Side</th><th>Price</th><th>Qty</th><th>Model %</th><th>Edge ¢</th><th>P&amp;L $</th><th class="hide-s">Time (UTC)</th></tr>${rows}</table></div></div>`;
  return layout("Paper trading", "/paper", body);
}

function statusPage(h: Awaited<ReturnType<typeof health>>) {
  const rows = (h.collectors as any[])
    .map(
      (c) =>
        `<tr><td>${esc(c.name)}</td><td>${c.last_ok_ms ? ago(c.last_ok_ms) : "never"}</td><td class="${c.last_error ? "neg" : ""}">${esc((c.last_error ?? "").split("\n")[0]).slice(0, 160)}</td></tr>`,
    )
    .join("");
  const counts = Object.entries(h.counts)
    .map(([k, v]) => `<tr><td>${esc(k)}</td><td>${v.toLocaleString()}</td></tr>`)
    .join("");
  return layout(
    "Recorder",
    "/status",
    `<div class="card"><h3>Collectors</h3><table><tr><th>Name</th><th>Last OK</th><th>Last error</th></tr>${rows}</table></div>
<div class="card"><h3>Rows stored</h3><table>${counts}</table></div>
<div class="card"><h3>Kalshi stream</h3><pre>${esc(JSON.stringify(h.stream, null, 1))}</pre></div>`,
  );
}
