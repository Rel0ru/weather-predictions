// Live scoring of recorded predictions against settled results, next to the market's own price at the
// same moment, plus the out-of-sample backtest summary produced by research/backtest_market.py.
import backtest from "../model/params/backtest_summary.json";
import { esc } from "./pages";

interface Scored {
  model: string;
  p: number;
  mid: number | null;
  y: number;
}

export async function performance(env: Env, url: URL): Promise<string> {
  const days = Math.min(60, Number(url.searchParams.get("days")) || 14);
  const since = Date.now() - days * 86400_000;
  // Predictions whose markets have settled. Rain rows key on the market ticker, so join on strike tickers.
  const r = await env.DB.prepare(
    `SELECT model, strikes, event_ticker FROM predictions WHERE ts_ms >= ? AND ts_ms <= ? ORDER BY ts_ms DESC LIMIT 6000`,
  )
    .bind(since, Date.now() - 30 * 60_000)
    .all<{ model: string; strikes: string; event_ticker: string }>();
  const tickers = [...new Set(r.results.flatMap((x) => (JSON.parse(x.strikes) as Array<{ t: string }>).map((s) => s.t)))];
  const results = new Map<string, string>();
  for (let i = 0; i < tickers.length; i += 90) {
    const part = tickers.slice(i, i + 90);
    const q = await env.DB.prepare(`SELECT ticker, result FROM markets WHERE ticker IN (${part.map(() => "?").join(",")}) AND result IN ('yes','no')`)
      .bind(...part)
      .all<{ ticker: string; result: string }>();
    for (const m of q.results) results.set(m.ticker, m.result);
  }
  const scored: Scored[] = [];
  for (const row of r.results) {
    for (const s of JSON.parse(row.strikes) as Array<{ t: string; p: number | null; bid: number | null; ask: number | null }>) {
      const res = results.get(s.t);
      if (!res || s.p === null) continue;
      const mid = s.bid !== null && s.ask !== null && s.ask > s.bid && s.ask - s.bid <= 0.2 ? (s.bid + s.ask) / 2 : null;
      scored.push({ model: row.model, p: s.p, mid, y: res === "yes" ? 1 : 0 });
    }
  }
  const byModel = new Map<string, Scored[]>();
  for (const s of scored) byModel.set(s.model, [...(byModel.get(s.model) ?? []), s]);
  const brier = (xs: Array<[number, number]>) => xs.reduce((a, [p, y]) => a + (p - y) ** 2, 0) / Math.max(1, xs.length);
  const ll = (xs: Array<[number, number]>) => -xs.reduce((a, [p, y]) => a + Math.log(Math.min(1 - 1e-4, Math.max(1e-4, y ? p : 1 - p))), 0) / Math.max(1, xs.length);
  const live = [...byModel.entries()]
    .map(([m, xs]) => {
      const both = xs.filter((x) => x.mid !== null);
      const bins = Array.from({ length: 10 }, () => ({ n: 0, p: 0, y: 0 }));
      for (const x of xs) {
        const b = bins[Math.min(9, Math.floor(x.p * 10))];
        b.n++;
        b.p += x.p;
        b.y += x.y;
      }
      const cal = bins
        .filter((b) => b.n > 0)
        .map((b) => `<tr><td>${Math.round((b.p / b.n) * 100)}%</td><td>${Math.round((b.y / b.n) * 100)}%</td><td>${b.n}</td></tr>`)
        .join("");
      return `<div class="card"><h3>${esc(m)}</h3>
<div class="meta">${xs.length} strike-predictions on settled markets in the last ${days} days; ${both.length} had a two-sided market (spread ≤ 20¢) at that moment.</div>
<table><tr><th></th><th>Brier</th><th>Log loss</th></tr>
<tr><td>Model, all</td><td>${brier(xs.map((x) => [x.p, x.y])).toFixed(4)}</td><td>${ll(xs.map((x) => [x.p, x.y])).toFixed(3)}</td></tr>
<tr><td>Model, where market quoted</td><td>${brier(both.map((x) => [x.p, x.y])).toFixed(4)}</td><td>${ll(both.map((x) => [x.p, x.y])).toFixed(3)}</td></tr>
<tr><td>Market mid, same moments</td><td>${brier(both.map((x) => [x.mid!, x.y])).toFixed(4)}</td><td>${ll(both.map((x) => [x.mid!, x.y])).toFixed(3)}</td></tr></table>
<h3 style="margin-top:10px">Calibration</h3><table><tr><th>Predicted (bin avg)</th><th>Happened</th><th>n</th></tr>${cal}</table></div>`;
    })
    .join("");
  const bt = backtest as any;
  const btHtml = bt?.families
    ? Object.entries(bt.families as Record<string, any>)
        .map(
          ([k, v]) =>
            `<div class="card"><h3>Backtest: ${esc(k)}</h3><div class="meta">${esc(v.note ?? "")}</div><table><tr><th></th><th>n</th><th>Brier</th><th>Log loss</th></tr>${(v.rows as any[])
              .map((x) => `<tr><td>${esc(x.name)}</td><td>${x.n}</td><td>${x.brier?.toFixed?.(4) ?? "–"}</td><td>${x.logloss?.toFixed?.(3) ?? "–"}</td></tr>`)
              .join("")}</table>${v.pnl ? `<div class="meta">${esc(v.pnl)}</div>` : ""}${reliabilityTable(v.reliability)}</div>`,
        )
        .join("")
    : "";
  return `<p class="meta">Live: predictions recorded by this tool, scored once Kalshi settles. Backtests: out-of-sample, inputs restricted to what had arrived at each decision time. <a href="?days=7">7d</a> · <a href="?days=14">14d</a> · <a href="?days=30">30d</a></p>
${live || '<div class="card">No settled markets with recorded predictions yet: live scores appear after the first events settle.</div>'}
${btHtml}`;
}

/** Out-of-sample reliability: for each probability bin, the average forecast and how often it happened. */
function reliabilityTable(rel: Record<string, Array<[number, number, number, number]>> | undefined): string {
  if (!rel) return "";
  const cols = Object.keys(rel);
  const names: Record<string, string> = { model_all: "Model (all)", model_quoted: "Model (quoted)", market_quoted: "Market (quoted)" };
  const bins = [...new Set(cols.flatMap((c) => rel[c].map((b) => b[0])))].sort((a, b) => a - b);
  const cell = (c: string, lo: number) => {
    const b = rel[c].find((x) => x[0] === lo);
    return b ? `${Math.round(b[1] * 100)}→${Math.round(b[2] * 100)}% <span class="mut">(${b[3]})</span>` : "–";
  };
  return `<h3 style="margin-top:10px">Calibration (forecast → happened)</h3><div class="scroll"><table><tr><th>Bin</th>${cols.map((c) => `<th>${names[c] ?? c}</th>`).join("")}</tr>${bins
    .map((lo) => `<tr><td>${Math.round(lo * 100)}–${Math.round(lo * 100) + 10}%</td>${cols.map((c) => `<td>${cell(c, lo)}</td>`).join("")}</tr>`)
    .join("")}</table></div>`;
}
