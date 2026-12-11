// Risk limits, kill switch and fees. Every order (paper or, once approved, live) goes through checkOrder.

export interface RiskSettings {
  kill_switch: boolean; // true = no new orders of any kind
  live_enabled: boolean; // must stay false until the owner approves live trading
  min_edge: number; // expected value per contract after fees, dollars
  max_order_dollars: number;
  max_event_exposure: number;
  max_total_exposure: number;
  max_daily_loss: number;
  min_price: number;
  max_price: number;
  max_quote_age_ms: number;
}

export const DEFAULT_RISK: RiskSettings = {
  kill_switch: false,
  live_enabled: false,
  min_edge: 0.04,
  max_order_dollars: 5,
  max_event_exposure: 15,
  max_total_exposure: 150,
  max_daily_loss: 30,
  min_price: 0.03,
  max_price: 0.97,
  max_quote_age_ms: 15 * 60_000,
};

export async function getRisk(env: Env): Promise<RiskSettings> {
  const r = await env.DB.prepare("SELECT value FROM settings WHERE key='risk'").first<{ value: string }>();
  const s = { ...DEFAULT_RISK, ...(r ? JSON.parse(r.value) : {}) };
  s.live_enabled = false; // hard off in this build: live trading needs an explicit code change after approval
  return s;
}

export async function setRisk(env: Env, patch: Partial<RiskSettings>): Promise<RiskSettings> {
  const cur = await getRisk(env);
  const next = { ...cur, ...patch, live_enabled: false };
  await env.DB.prepare("INSERT OR REPLACE INTO settings (key, value, updated_ms) VALUES ('risk', ?, ?)").bind(JSON.stringify(next), Date.now()).run();
  return next;
}

/** Kalshi taker fee for an order: ceil to the cent of 0.07 * count * P * (1 - P), times the series multiplier. */
export function takerFee(price: number, count: number, multiplier = 1): number {
  return (Math.ceil(0.07 * count * price * (1 - price) * multiplier * 100 - 1e-9) / 100);
}

export interface OrderIntent {
  ticker: string;
  event_ticker: string;
  side: "yes" | "no";
  price: number; // price paid per contract for that side
  count: number;
  model_p: number; // model P(YES)
  quote_ts: number;
}

export interface Exposure {
  total: number;
  byEvent: Map<string, number>;
  dailyPnl: number;
}

export function checkOrder(o: OrderIntent, risk: RiskSettings, exp: Exposure, now: number): string | null {
  if (risk.kill_switch) return "kill switch on";
  if (exp.dailyPnl <= -risk.max_daily_loss) return `daily loss limit (${exp.dailyPnl.toFixed(2)})`;
  if (o.price < risk.min_price || o.price > risk.max_price) return "price outside allowed range";
  if (now - o.quote_ts > risk.max_quote_age_ms) return "stale quote";
  const cost = o.price * o.count;
  if (cost > risk.max_order_dollars + 1e-9) return "per-order limit";
  if ((exp.byEvent.get(o.event_ticker) ?? 0) + cost > risk.max_event_exposure + 1e-9) return "event exposure limit";
  if (exp.total + cost > risk.max_total_exposure + 1e-9) return "total exposure limit";
  return null;
}
