import { authorized } from "./auth";
import { runSchedule } from "../schedule";

function json(data: unknown, status = 200, extra: Record<string, string> = {}) {
  return new Response(JSON.stringify(data, null, 2), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", ...extra },
  });
}

export async function health(env: Env) {
  const collectors = await env.DB.prepare("SELECT name, last_run_ms, last_ok_ms, last_error, stats FROM collector_state ORDER BY name").all();
  const stub = env.KALSHI_STREAM.get(env.KALSHI_STREAM.idFromName("main"));
  const stream = await stub.fetch("https://do/status").then((r) => r.json()).catch((e) => ({ error: String(e) }));
  const counts: Record<string, number> = {};
  for (const t of ["index_points", "metar", "twc_daily", "cli_products", "nbm_files", "markets", "quotes", "trades", "rfqs", "raw_items", "raw_bundles"]) {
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

  if (url.pathname === "/api/health") return json(await health(env), 200, extra);
  if (url.pathname === "/api/run" && req.method === "POST") {
    ctx.waitUntil(runSchedule(env, Number(url.searchParams.get("t")) || Date.now()));
    return json({ started: true }, 202, extra);
  }
  if (url.pathname === "/" || url.pathname === "/status") {
    const h = await health(env);
    return new Response(statusPage(h), { headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store", ...extra } });
  }
  return json({ error: "not found" }, 404, extra);
}

function esc(s: unknown) {
  return String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);
}

function statusPage(h: Awaited<ReturnType<typeof health>>) {
  const ago = (ms: number | null) => (ms ? `${Math.round((Date.now() - ms) / 1000)}s ago` : "never");
  const rows = (h.collectors as any[])
    .map(
      (c) =>
        `<tr><td>${esc(c.name)}</td><td>${ago(c.last_ok_ms)}</td><td class="${c.last_error ? "err" : ""}">${esc((c.last_error ?? "").split("\n")[0]).slice(0, 160)}</td></tr>`,
    )
    .join("");
  const counts = Object.entries(h.counts)
    .map(([k, v]) => `<tr><td>${esc(k)}</td><td>${v.toLocaleString()}</td></tr>`)
    .join("");
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Recorder status</title><style>
:root{--bg:#fff;--fg:#111;--mut:#666;--line:#e5e5e5;--err:#b00020}
@media (prefers-color-scheme:dark){:root{--bg:#111;--fg:#eee;--mut:#999;--line:#333;--err:#ff6b6b}}
body{background:var(--bg);color:var(--fg);font:15px/1.4 system-ui,sans-serif;margin:0;padding:16px;max-width:960px}
table{border-collapse:collapse;width:100%;margin:8px 0 24px}td{border-bottom:1px solid var(--line);padding:6px 4px;vertical-align:top;word-break:break-word}
.err{color:var(--err)} h1{font-size:20px} h2{font-size:16px;color:var(--mut)} pre{white-space:pre-wrap;word-break:break-word;font-size:12px}
</style></head><body><h1>Recorder status</h1>
<h2>Collectors</h2><table>${rows}</table><h2>Rows stored</h2><table>${counts}</table>
<h2>Kalshi stream</h2><pre>${esc(JSON.stringify(h.stream, null, 1))}</pre></body></html>`;
}
