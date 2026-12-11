// Durable Object holding one authenticated WebSocket to Kalshi. Records ticker, trades, order-book
// deltas, lifecycle (settlement) events and RFQs for weather markets, with our receipt time per message.
import { DurableObject } from "cloudflare:workers";
import { dollars, kalshiAuthHeaders } from "../lib/kalshi";
import { runBatches, writeStreamBundle } from "../lib/raw";

const WEATHER = /^KX(HIGH|LOW|TEMP|RAIN|SNOW|WIND|AVGT|WEEKHT|HEATA|HDD|CDD|PRECIP|FIRSTSNOW|MONTHLOW|MSNLOWT|SJCLOWT|DENHIGH|HOUHIGH|PHILHIGH|MINNYC|RFQRAIN)|^KX[A-Z]{3,5}SNOWM/;
const ALARM_MS = 15_000;
const FLUSH_MS = 60_000;
const RESUB_MS = 5 * 60_000;

interface Top {
  yes_bid: number | null;
  yes_ask: number | null;
  yes_bid_size: number | null;
  yes_ask_size: number | null;
  last: number | null;
  volume: number | null;
  oi: number | null;
  ts: number;
}

export class KalshiStream extends DurableObject<Env> {
  private ws: WebSocket | null = null;
  private connecting = false;
  private connectedAt = 0;
  private lastMsgAt = 0;
  private failures = 0;
  private nextConnectAt = 0;
  private buffer: string[] = [];
  private lastFlush = Date.now();
  private lastResub = 0;
  private sids: Record<string, number> = {};
  private subscribed = new Set<string>();
  private seq: Record<number, number> = {};
  private dirtyTop = new Map<string, Top>();
  private trades: Array<[string, string, number, number, number, string | null]> = [];
  private lifecycle: Array<{ ticker: string; result: string | null; value: string | null; ts: number; type: string }> = [];
  // RFQs arrive at tens per second; D1 gets one aggregate row per market per flush, R2 gets every message.
  private rfqAgg = new Map<string, { n: number; deleted: number; first: number; last: number; maxContracts: number; sumContracts: number }>();
  private lastRfqFlush = Date.now();
  // D1 row writes are metered: RFQ aggregates (tens of thousands of markets an hour) are written hourly.
  private static RFQ_FLUSH_MS = 60 * 60_000;
  private counts: Record<string, number> = {};
  private msgId = 1;
  private lastError = "";

  async fetch(req: Request): Promise<Response> {
    const url = new URL(req.url);
    if (url.pathname.endsWith("/ensure")) {
      await this.ensure();
      return Response.json(this.status());
    }
    return Response.json(this.status());
  }

  private status() {
    return {
      connected: !!this.ws,
      connectedAt: this.connectedAt,
      lastMsgAt: this.lastMsgAt,
      failures: this.failures,
      subscribedMarkets: this.subscribed.size,
      sids: this.sids,
      buffered: this.buffer.length,
      counts: this.counts,
      lastError: this.lastError,
    };
  }

  private async ensure() {
    const alarm = await this.ctx.storage.getAlarm();
    if (!alarm) await this.ctx.storage.setAlarm(Date.now() + ALARM_MS);
    const stale = this.ws && Date.now() - this.lastMsgAt > 90_000;
    if (stale) {
      try {
        this.ws?.close(1000, "stale");
      } catch {}
      this.ws = null;
    }
    if (!this.ws && !this.connecting && Date.now() >= this.nextConnectAt) await this.openSocket();
  }

  async alarm() {
    try {
      await this.ensure();
      if (this.ws && Date.now() - this.lastResub > RESUB_MS) await this.resubscribe();
      if (Date.now() - this.lastFlush > FLUSH_MS || this.buffer.length > 20_000) await this.flush();
    } catch (e) {
      this.lastError = String(e);
    } finally {
      await this.ctx.storage.setAlarm(Date.now() + ALARM_MS);
    }
  }

  private send(obj: Record<string, unknown>) {
    this.ws?.send(JSON.stringify({ id: this.msgId++, ...obj }));
  }

  private async openSocket() {
    this.connecting = true;
    try {
      const path = new URL(this.env.KALSHI_WS).pathname;
      const auth = await kalshiAuthHeaders(this.env, "GET", path);
      const res = await fetch(this.env.KALSHI_WS.replace(/^wss:/, "https:"), { headers: { Upgrade: "websocket", ...auth } });
      const ws = res.webSocket;
      if (!ws) throw new Error(`ws upgrade failed ${res.status} ${await res.text().catch(() => "")}`);
      ws.accept();
      this.ws = ws;
      this.connectedAt = this.lastMsgAt = Date.now();
      this.sids = {};
      this.subscribed.clear();
      this.seq = {};
      ws.addEventListener("message", (ev) => this.onMessage(typeof ev.data === "string" ? ev.data : new TextDecoder().decode(ev.data as ArrayBuffer)));
      const drop = (why: string) => {
        if (this.ws === ws) {
          this.ws = null;
          this.lastError = why;
          this.buffer.push(JSON.stringify({ a: Date.now(), local: "disconnect", why }));
        }
      };
      ws.addEventListener("close", (ev) => drop(`close ${ev.code} ${ev.reason}`));
      ws.addEventListener("error", () => drop("error"));
      this.buffer.push(JSON.stringify({ a: Date.now(), local: "connected" }));
      this.send({ cmd: "subscribe", params: { channels: ["market_lifecycle_v2"] } });
      this.send({ cmd: "subscribe", params: { channels: ["cover_market_lifecycle"] } });
      this.send({ cmd: "subscribe", params: { channels: ["communications"] } });
      await this.resubscribe();
      this.failures = 0;
    } catch (e) {
      this.failures++;
      this.lastError = String(e);
      this.nextConnectAt = Date.now() + Math.min(300_000, 5_000 * 2 ** Math.min(this.failures, 6));
    } finally {
      this.connecting = false;
    }
  }

  /** Syncs market subscriptions (ticker, trade, orderbook) with the open tracked markets in D1. */
  private async resubscribe() {
    this.lastResub = Date.now();
    const rows = await this.env.DB.prepare(
      `SELECT m.ticker FROM markets m JOIN series s ON s.ticker = m.series_ticker
       WHERE s.tracked = 1 AND m.status IN ('active','open','initialized') AND m.close_ms > ? AND m.series_ticker NOT LIKE 'KXRFQ%'`,
    )
      .bind(Date.now())
      .all<{ ticker: string }>();
    const want = new Set(rows.results.map((r) => r.ticker));
    const add = [...want].filter((t) => !this.subscribed.has(t));
    const del = [...this.subscribed].filter((t) => !want.has(t));
    const channels = ["ticker", "trade", "orderbook_delta"];
    for (let i = 0; i < add.length; i += 200) {
      const part = add.slice(i, i + 200);
      if (channels.every((c) => this.sids[c] !== undefined)) {
        for (const c of channels) this.send({ cmd: "update_subscription", params: { sids: [this.sids[c]], market_tickers: part, action: "add_markets" } });
      } else {
        // repeated subscribe on a channel adds markets to the existing sid
        this.send({ cmd: "subscribe", params: { channels, market_tickers: part } });
      }
      part.forEach((t) => this.subscribed.add(t));
    }
    if (del.length && channels.every((c) => this.sids[c] !== undefined)) {
      for (let i = 0; i < del.length; i += 200) {
        const part = del.slice(i, i + 200);
        for (const c of channels) this.send({ cmd: "update_subscription", params: { sids: [this.sids[c]], market_tickers: part, action: "delete_markets" } });
      }
      del.forEach((t) => this.subscribed.delete(t));
    }
  }

  private onMessage(data: string) {
    const now = Date.now();
    this.lastMsgAt = now;
    let m: any;
    try {
      m = JSON.parse(data);
    } catch {
      return;
    }
    const type: string = m.type ?? "?";
    const msg = m.msg ?? {};
    const ticker: string | undefined = msg.market_ticker;
    if (type === "market_lifecycle_v2" || type === "event_lifecycle") {
      const t = ticker ?? msg.event_ticker ?? "";
      if (!WEATHER.test(t)) return; // whole-exchange channel: keep weather only
    }
    if (type === "rfq_created" || type === "rfq_deleted" || type.startsWith("quote_")) {
      if (!ticker || !WEATHER.test(ticker)) return;
    }
    if (type.startsWith("rfq_batch") || type.startsWith("batch_")) {
      if (!data.includes("KXRFQRAIN")) return;
    }
    this.counts[type] = (this.counts[type] ?? 0) + 1;
    this.buffer.push(`{"a":${now},"m":${data}}`);

    if (type === "subscribed") {
      this.sids[msg.channel] = msg.sid;
      return;
    }
    if (type === "error") {
      this.lastError = data.slice(0, 300);
      return;
    }
    if (typeof m.seq === "number" && typeof m.sid === "number") {
      const prev = this.seq[m.sid];
      if (prev !== undefined && m.seq !== prev + 1 && this.sids.orderbook_delta === m.sid) {
        this.send({ cmd: "update_subscription", params: { sids: [m.sid], action: "get_snapshot" } });
        this.buffer.push(JSON.stringify({ a: now, local: "seq_gap", sid: m.sid, expected: prev + 1, got: m.seq }));
      }
      this.seq[m.sid] = m.seq;
    }
    switch (type) {
      case "ticker":
        this.dirtyTop.set(ticker!, {
          yes_bid: dollars(msg.yes_bid_dollars),
          yes_ask: dollars(msg.yes_ask_dollars),
          yes_bid_size: dollars(msg.yes_bid_size_fp),
          yes_ask_size: dollars(msg.yes_ask_size_fp),
          last: dollars(msg.price_dollars),
          volume: dollars(msg.volume_fp),
          oi: dollars(msg.open_interest_fp),
          ts: msg.ts_ms ?? now,
        });
        break;
      case "trade":
        this.trades.push([msg.trade_id, ticker!, msg.ts_ms ?? now, dollars(msg.yes_price_dollars) ?? 0, dollars(msg.count_fp) ?? 0, msg.taker_side ?? null]);
        break;
      case "market_lifecycle_v2":
      case "cover_market_lifecycle":
        if (msg.event_type === "determined" || msg.event_type === "settled")
          this.lifecycle.push({ ticker: ticker!, result: msg.result ?? null, value: msg.settlement_value ?? null, ts: now, type: msg.event_type });
        break;
      case "rfq_created":
      case "rfq_deleted": {
        const a = this.rfqAgg.get(ticker!) ?? { n: 0, deleted: 0, first: now, last: now, maxContracts: 0, sumContracts: 0 };
        const c = dollars(msg.contracts_fp) ?? 0;
        if (type === "rfq_created") {
          a.n++;
          a.sumContracts += c;
          a.maxContracts = Math.max(a.maxContracts, c);
        } else a.deleted++;
        a.last = now;
        this.rfqAgg.set(ticker!, a);
        break;
      }
    }
  }

  private async flush() {
    const lines = this.buffer;
    this.buffer = [];
    this.lastFlush = Date.now();
    const stmts: D1PreparedStatement[] = [];
    for (const [t, q] of this.dirtyTop) {
      stmts.push(
        this.env.DB.prepare(
          `INSERT OR IGNORE INTO quotes (ticker, ts_ms, yes_bid, yes_ask, yes_bid_size, yes_ask_size, last_price, volume, open_interest, source)
           VALUES (?,?,?,?,?,?,?,?,?,?)`,
        ).bind(t, q.ts, q.yes_bid, q.yes_ask, q.yes_bid_size, q.yes_ask_size, q.last, q.volume, q.oi, "ws"),
      );
    }
    this.dirtyTop.clear();
    for (const tr of this.trades)
      stmts.push(this.env.DB.prepare("INSERT OR IGNORE INTO trades (trade_id, ticker, ts_ms, yes_price, count, taker_side) VALUES (?,?,?,?,?,?)").bind(...tr));
    this.trades = [];
    for (const l of this.lifecycle) {
      if (l.type === "determined")
        stmts.push(
          this.env.DB.prepare("UPDATE markets SET result=COALESCE(?, result), status='determined', updated_ms=? WHERE ticker=?").bind(l.result, l.ts, l.ticker),
        );
    }
    this.lifecycle = [];
    const flushRfq = Date.now() - this.lastRfqFlush >= KalshiStream.RFQ_FLUSH_MS;
    for (const [t, a] of flushRfq ? this.rfqAgg : new Map()) {
      stmts.push(
        this.env.DB.prepare(
          `INSERT INTO rfq_markets (market_ticker, first_seen_ms, last_seen_ms, rfqs, deletes, max_contracts, sum_contracts) VALUES (?,?,?,?,?,?,?)
           ON CONFLICT(market_ticker) DO UPDATE SET last_seen_ms=excluded.last_seen_ms, rfqs=rfqs+excluded.rfqs, deletes=deletes+excluded.deletes,
             max_contracts=MAX(max_contracts, excluded.max_contracts), sum_contracts=sum_contracts+excluded.sum_contracts`,
        ).bind(t, a.first, a.last, a.n, a.deleted, a.maxContracts, a.sumContracts),
      );
    }
    if (flushRfq) {
      this.rfqAgg.clear();
      this.lastRfqFlush = Date.now();
    }
    try {
      await writeStreamBundle(this.env, "kalshi-ws", lines);
      await runBatches(this.env, stmts);
    } catch (e) {
      this.lastError = `flush: ${e}`;
      // keep the raw lines for the next attempt rather than losing them
      this.buffer = lines.concat(this.buffer);
    }
  }
}
