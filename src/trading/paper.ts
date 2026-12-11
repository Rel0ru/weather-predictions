// Paper trading: takes the model's side against displayed Kalshi quotes when the edge clears fees and
// the risk limits allow it. Fills are simulated at the displayed ask (taker). Results settle from Kalshi.
import { runBatches } from "../lib/raw";
import type { StrikeRow } from "../engine/predict";
import { checkOrder, Exposure, getRisk, takerFee } from "./risk";
import { latestQuotes } from "../engine/markets";

export async function exposure(env: Env, now: number): Promise<Exposure> {
  const open = await env.DB.prepare(
    "SELECT ticker, event_ticker, side, price, count, fee FROM paper_orders WHERE status='filled' AND result IS NULL",
  ).all<{ ticker: string; event_ticker: string; side: string; price: number; count: number; fee: number }>();
  const byEvent = new Map<string, number>();
  for (const o of open.results) byEvent.set(o.event_ticker, (byEvent.get(o.event_ticker) ?? 0) + o.price * o.count + o.fee);
  const dayStart = now - (now % 86400_000);
  // realized: positions that settled today (whenever they were opened)
  const realized = await env.DB.prepare("SELECT COALESCE(SUM(pnl),0) AS p FROM paper_orders WHERE status='filled' AND settled_ms >= ?")
    .bind(dayStart)
    .first<{ p: number }>();
  // unrealized: open positions marked at what they could be sold for now (YES at the bid, NO at 1 - ask)
  const quotes = await latestQuotes(env, [...new Set(open.results.map((o) => o.ticker))], now);
  let unrealized = 0;
  for (const o of open.results) {
    const q = quotes.get(o.ticker);
    const mark = o.side === "yes" ? (q?.yes_bid ?? 0) : q?.yes_ask !== null && q?.yes_ask !== undefined ? 1 - q.yes_ask : 0;
    unrealized += (mark - o.price) * o.count - o.fee;
  }
  return { total: [...byEvent.values()].reduce((a, b) => a + b, 0), byEvent, dailyPnl: (realized?.p ?? 0) + unrealized };
}

export async function paperTrade(
  env: Env,
  rows: Array<{ event_ticker: string; strikes: StrikeRow[]; close_ms: number | null }>,
  now: number,
): Promise<{ orders: number; blocked: number }> {
  const risk = await getRisk(env);
  const exp = await exposure(env, now);
  const held = await env.DB.prepare("SELECT DISTINCT ticker FROM paper_orders WHERE status='filled' AND result IS NULL").all<{ ticker: string }>();
  const holding = new Set(held.results.map((r) => r.ticker));
  // Log a blocked opportunity at most once per market per hour, so the order log stays readable.
  const recentRej = await env.DB.prepare("SELECT DISTINCT ticker FROM paper_orders WHERE status='rejected' AND ts_ms > ?")
    .bind(now - 3600_000)
    .all<{ ticker: string }>();
  const rejected = new Set(recentRej.results.map((r) => r.ticker));
  const stmts: D1PreparedStatement[] = [];
  let orders = 0,
    blocked = 0;
  for (const ev of rows) {
    if (ev.close_ms && ev.close_ms - now < 5 * 60_000) continue; // no new positions in the last minutes
    for (const s of ev.strikes) {
      if (s.p === null || holding.has(s.t)) continue;
      const cands: Array<{ side: "yes" | "no"; price: number; ev: number }> = [];
      if (s.ask !== null && s.ask > 0 && s.ask < 1) cands.push({ side: "yes", price: s.ask, ev: s.p - s.ask });
      if (s.bid !== null && s.bid > 0 && s.bid < 1) cands.push({ side: "no", price: 1 - s.bid, ev: s.bid - s.p });
      for (const c of cands) {
        const count = Math.max(1, Math.floor(risk.max_order_dollars / c.price));
        const fee = takerFee(c.price, count);
        const edge = c.ev - fee / count;
        if (edge < risk.min_edge) continue;
        const intent = { ticker: s.t, event_ticker: ev.event_ticker, side: c.side, price: c.price, count, model_p: s.p, quote_ts: s.qts ?? 0 };
        const why = checkOrder(intent, risk, exp, now);
        if (why && rejected.has(s.t)) {
          blocked++;
          break;
        }
        if (why) rejected.add(s.t);
        stmts.push(
          env.DB.prepare(
            "INSERT INTO paper_orders (ts_ms, ticker, event_ticker, side, price, count, fee, model_p, edge, status, reason) VALUES (?,?,?,?,?,?,?,?,?,?,?)",
          ).bind(now, s.t, ev.event_ticker, c.side, c.price, count, fee, s.p, +edge.toFixed(4), why ? "rejected" : "filled", why),
        );
        if (why) {
          blocked++;
          continue;
        }
        orders++;
        holding.add(s.t);
        const cost = c.price * count + fee;
        exp.total += cost;
        exp.byEvent.set(ev.event_ticker, (exp.byEvent.get(ev.event_ticker) ?? 0) + cost);
        break;
      }
    }
  }
  await runBatches(env, stmts);
  return { orders, blocked };
}

/** Marks paper orders settled once Kalshi has a result for the market. */
export async function settlePaper(env: Env): Promise<number> {
  const r = await env.DB.prepare(
    `SELECT p.id, p.side, p.price, p.count, p.fee, m.result FROM paper_orders p JOIN markets m ON m.ticker = p.ticker
     WHERE p.status='filled' AND p.result IS NULL AND m.result IN ('yes','no')`,
  ).all<{ id: number; side: string; price: number; count: number; fee: number; result: string }>();
  const stmts = r.results.map((o) => {
    const win = o.side === o.result;
    const pnl = (win ? (1 - o.price) * o.count : -o.price * o.count) - o.fee;
    return env.DB.prepare("UPDATE paper_orders SET result=?, pnl=?, settled_ms=? WHERE id=?").bind(o.result, +pnl.toFixed(4), Date.now(), o.id);
  });
  await runBatches(env, stmts);
  return stmts.length;
}
