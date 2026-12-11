// Server-rendered pages: markets (model vs Kalshi), performance, paper trading, recorder status.

export function esc(s: unknown) {
  return String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);
}

const CSS = `
:root{--bg:#fbfbf9;--card:#fff;--fg:#16181d;--mut:#69707d;--line:#e6e6e2;--acc:#1f6feb;--pos:#0f7b3f;--neg:#b42318;--bar:#9db7e8;--barhi:#1f6feb;--chip:#f0f1ee}
@media (prefers-color-scheme:dark){:root:not([data-theme=light]){--bg:#0f1115;--card:#171a21;--fg:#e8eaee;--mut:#9aa3b2;--line:#272b35;--acc:#6ea8fe;--pos:#4cc38a;--neg:#ff7a70;--bar:#33476b;--barhi:#6ea8fe;--chip:#1f232c}}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--fg);font:15px/1.45 -apple-system,BlinkMacSystemFont,"Segoe UI",system-ui,sans-serif}
header{position:sticky;top:0;background:var(--bg);border-bottom:1px solid var(--line);padding:10px 16px;z-index:2;display:flex;gap:14px;align-items:baseline;flex-wrap:wrap}
header b{font-size:16px}nav a{color:var(--mut);text-decoration:none;margin-right:12px}nav a.on{color:var(--fg);font-weight:600}
main{padding:12px 16px 40px;max-width:1100px;margin:0 auto}
.filters{display:flex;gap:8px;flex-wrap:wrap;margin:4px 0 12px}.filters a{background:var(--chip);color:var(--fg);padding:4px 10px;border-radius:14px;text-decoration:none;font-size:13px}.filters a.on{background:var(--acc);color:#fff}
.card{background:var(--card);border:1px solid var(--line);border-radius:10px;padding:12px;margin:0 0 12px}
.head{display:flex;justify-content:space-between;gap:8px;flex-wrap:wrap}.head h3{margin:0;font-size:15px}.meta{color:var(--mut);font-size:12.5px}
table{border-collapse:collapse;width:100%;font-variant-numeric:tabular-nums}th,td{padding:5px 6px;border-bottom:1px solid var(--line);text-align:right;white-space:nowrap}
th:first-child,td:first-child{text-align:left;white-space:normal}th{font-weight:500;color:var(--mut);font-size:12.5px}
.pos{color:var(--pos);font-weight:600}.neg{color:var(--neg);font-weight:600}.mut{color:var(--mut)}
.bars{display:flex;align-items:flex-end;gap:1px;height:42px;margin:8px 0 2px}.bars div{flex:1;background:var(--bar);min-width:0;border-radius:1px 1px 0 0}.bars div.hi{background:var(--barhi)}
.axis{display:flex;justify-content:space-between;font-size:11px;color:var(--mut)}
.scroll{overflow-x:auto}.kpi{display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:8px;margin-bottom:12px}
.kpi div{background:var(--card);border:1px solid var(--line);border-radius:10px;padding:10px}.kpi b{display:block;font-size:20px}.kpi span{color:var(--mut);font-size:12.5px}
pre{white-space:pre-wrap;word-break:break-word;font-size:12px}
@media (max-width:600px){th,td{padding:5px 3px;font-size:13px}.hide-s{display:none}}
`;

export function layout(title: string, active: string, body: string): string {
  const nav = [
    ["/", "Markets"],
    ["/performance", "Performance"],
    ["/paper", "Paper trading"],
    ["/status", "Recorder"],
  ]
    .map(([h, n]) => `<a href="${h}" class="${active === h ? "on" : ""}">${n}</a>`)
    .join("");
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(title)}</title><style>${CSS}</style></head><body><header><b>Weather fair prices</b><nav>${nav}</nav></header><main>${body}</main></body></html>`;
}

export const pct = (p: number | null | undefined) => (p === null || p === undefined ? "–" : `${Math.round(p * 100)}`);
export const cents = (p: number | null | undefined) => (p === null || p === undefined ? "–" : `${Math.round(p * 100)}`);

export function ago(ms: number, now = Date.now()) {
  const s = Math.round((now - ms) / 1000);
  if (s < 90) return `${s}s ago`;
  if (s < 5400) return `${Math.round(s / 60)}m ago`;
  return `${Math.round(s / 3600)}h ago`;
}

export function distBars(dist: { v0: number; step: number; p: number[] }, unit: string): string {
  const max0 = Math.max(...dist.p, 1e-9);
  let i0 = dist.p.findIndex((p) => p > max0 * 0.01);
  let i1 = dist.p.length - 1 - [...dist.p].reverse().findIndex((p) => p > max0 * 0.01);
  if (i0 < 0) i0 = 0;
  if (i1 < i0) i1 = dist.p.length - 1;
  // aggregate into at most 48 bars so fine-grained (0.01 F) distributions fit on a phone
  const n = i1 - i0 + 1;
  const per = Math.max(1, Math.ceil(n / 48));
  const bins: Array<{ p: number; from: number; to: number }> = [];
  for (let i = i0; i <= i1; i += per) {
    let p = 0;
    for (let j = i; j < Math.min(i + per, i1 + 1); j++) p += dist.p[j];
    bins.push({ p, from: dist.v0 + i * dist.step, to: dist.v0 + Math.min(i + per - 1, i1) * dist.step });
  }
  const max = Math.max(...bins.map((b) => b.p), 1e-9);
  const dec = dist.step < 1 ? 2 : 0;
  const bars = bins
    .map((b) => `<div class="${b.p === max ? "hi" : ""}" style="height:${Math.max(2, Math.round((b.p / max) * 42))}px" title="${b.from.toFixed(dec)}${per > 1 ? "–" + b.to.toFixed(dec) : ""}${unit}: ${(b.p * 100).toFixed(1)}%"></div>`)
    .join("");
  const fmt = (v: number) => v.toFixed(dist.step < 1 ? 1 : 0);
  return `<div class="bars">${bars}</div><div class="axis"><span>${fmt(bins[0].from)}${unit}</span><span>${fmt(bins[bins.length - 1].to)}${unit}</span></div>`;
}
