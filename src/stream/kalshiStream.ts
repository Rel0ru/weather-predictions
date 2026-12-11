// Durable Object holding one authenticated WebSocket to Kalshi.
// - Tracked series: ticker, trades and order-book deltas for their open markets, plus lifecycle events.
// - Weather point markets (KXRFQRAIN*): RFQ (communications) and cover-market lifecycle messages.
// Every kept message goes to R2 with our receipt time (raw/kalshi-ws/..., raw/kalshi-rfq/...). The latest
// top of book per market is held in memory and served to the prediction engine (/quotes). D1 only gets
// market determinations (a handful of rows a day).
import { DurableObject } from "cloudflare:workers";
import { isRfqTicker, isTrackedTicker, TRACKED_SERIES } from "../config/tracked";
import { dollars, kalshiAuthHeaders } from "../lib/kalshi";
import { runBatches, writeStreamBundle } from "../lib/raw";

const ALARM_MS = 15_000;
const FLUSH_MS = 60_000;
const RESUB_MS = 5 * 60_000;

export interface Top {
  yes_bid: number | null;
  yes_ask: number | null;
  ts: number;
}

export class KalshiStream extends DurableObject<Env> {
  private ws: WebSocket | null = null;
  private connecting = false;
  private connectedAt = 0;
  private lastMsgAt = 0;
  private failures = 0;
  private nextConnectAt = 0;
  private book: string[] = []; // tracked-market messages
  private rfq: string[] = []; // point-market messages
  private lastFlush = Date.now();
  private lastResub = 0;
  private sids: Record<string, number> = {};
  private subscribed = new Set<string>();
  private seq: Record<number, number> = {};
  private top = new Map<string, Top>();
  private determined: Array<{ ticker: string; result: string | null; ts: number }> = [];
  private counts: Record<string, number> = {};
  private msgId = 1;
  private lastError = "";

  async fetch(req: Request): Promise<Response> {
    const url = new URL(req.url);
    if (url.pathname.endsWith("/ensure")) {
      await this.ensure();
      return Response.json(this.status());
    }
    if (url.pathname.endsWith("/quotes")) {
      const want = req.method === "POST" ? ((await req.json()) as string[]) : [...this.top.keys()];
      const out: Record<string, Top> = {};
      for (const t of want) {
        const q = this.top.get(t);
        if (q) out[t] = q;
      }
      return Response.json(out);
    }
    if (url.pathname.endsWith("/seed") && req.method === "POST") {
      // REST snapshots fill markets the stream has not updated yet (never overwrite fresher stream data)
      const snap = (await req.json()) as Record<string, [number | null, number | null, number]>;
      for (const [t, [bid, ask, ts]] of Object.entries(snap)) {
        const cur = this.top.get(t);
        if (!cur || cur.ts < ts - 5 * 60_000) this.top.set(t, { yes_bid: bid, yes_ask: ask, ts });
      }
      return Response.json({ ok: true, size: this.top.size });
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
      quotesHeld: this.top.size,
      sids: this.sids,
      buffered: this.book.length + this.rfq.length,
      counts: this.counts,
      lastError: this.lastError,
    };
  }

  private async ensure() {
    // The cron calls this every minute, so it also backstops the alarm: re-arm a missing or stale alarm
    // and do any overdue periodic work here.
    const alarm = await this.ctx.storage.getAlarm();
    if (!alarm || alarm < Date.now() - 2 * ALARM_MS) await this.ctx.storage.setAlarm(Date.now() + ALARM_MS);
    if (this.ws && Date.now() - this.lastMsgAt > 90_000) {
      try {
        this.ws.close(1000, "stale");
      } catch {}
      this.ws = null;
    }
    if (!this.ws && !this.connecting && Date.now() >= this.nextConnectAt) await this.openSocket();
    if (this.ws && Date.now() - this.lastResub > RESUB_MS) await this.resubscribe();
    if (Date.now() - this.lastFlush > FLUSH_MS || this.book.length + this.rfq.length > 20_000) await this.flush();
  }

  async alarm() {
    try {
      await this.ensure();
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
      ws.addEventListener("message", (ev) => {
        // A frame can carry several newline-separated messages and ends with a newline.
        const text = typeof ev.data === "string" ? ev.data : new TextDecoder().decode(ev.data as ArrayBuffer);
        for (const part of text.split("\n")) if (part.trim()) this.onMessage(part.trim());
      });
      const drop = (why: string) => {
        if (this.ws === ws) {
          this.ws = null;
          this.lastError = why;
          this.book.push(JSON.stringify({ a: Date.now(), local: "disconnect", why }));
        }
      };
      ws.addEventListener("close", (ev) => drop(`close ${ev.code} ${ev.reason}`));
      ws.addEventListener("error", () => drop("error"));
      this.book.push(JSON.stringify({ a: Date.now(), local: "connected" }));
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

  /** Syncs market subscriptions with the open markets of the tracked series. */
  private async resubscribe() {
    this.lastResub = Date.now();
    const rows = await this.env.DB.prepare(
      `SELECT ticker FROM markets WHERE series_ticker IN (${TRACKED_SERIES.map(() => "?").join(",")})
       AND status IN ('active','open','initialized') AND close_ms > ?`,
    )
      .bind(...TRACKED_SERIES, Date.now())
      .all<{ ticker: string }>();
    const want = new Set(rows.results.map((r) => r.ticker));
    const add = [...want].filter((t) => !this.subscribed.has(t));
    const del = [...this.subscribed].filter((t) => !want.has(t));
    const channels = ["ticker", "trade", "orderbook_delta"];
    const ready = channels.every((c) => this.sids[c] !== undefined);
    for (let i = 0; i < add.length; i += 200) {
      const part = add.slice(i, i + 200);
      if (ready) {
        for (const c of channels) this.send({ cmd: "update_subscription", params: { sids: [this.sids[c]], market_tickers: part, action: "add_markets" } });
      } else {
        this.send({ cmd: "subscribe", params: { channels, market_tickers: part, send_initial_snapshot: true } });
      }
      part.forEach((t) => this.subscribed.add(t));
    }
    if (del.length && ready) {
      for (let i = 0; i < del.length; i += 200) {
        const part = del.slice(i, i + 200);
        for (const c of channels) this.send({ cmd: "update_subscription", params: { sids: [this.sids[c]], market_tickers: part, action: "delete_markets" } });
      }
    }
    for (const t of del) {
      this.subscribed.delete(t);
      this.top.delete(t);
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
    const ticker: string = msg.market_ticker ?? msg.event_ticker ?? "";
    let dest: string[] | null = null;
    if (type === "subscribed" || type === "error" || type === "ok" || type === "unsubscribed") dest = this.book;
    else if (isRfqTicker(ticker) || (type.startsWith("rfq_batch") && data.includes("KXRFQRAIN"))) dest = this.rfq;
    else if (isTrackedTicker(ticker)) dest = this.book;
    if (!dest) return; // other series and other RFQs are not recorded
    this.counts[type] = (this.counts[type] ?? 0) + 1;
    dest.push(`{"a":${now},"m":${data}}`);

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
        this.book.push(JSON.stringify({ a: now, local: "seq_gap", sid: m.sid, expected: prev + 1, got: m.seq }));
      }
      this.seq[m.sid] = m.seq;
    }
    if (type === "ticker") {
      this.top.set(ticker, { yes_bid: dollars(msg.yes_bid_dollars), yes_ask: dollars(msg.yes_ask_dollars), ts: msg.ts_ms ?? now });
    } else if (type === "market_lifecycle_v2" && msg.event_type === "determined" && isTrackedTicker(ticker)) {
      this.determined.push({ ticker, result: msg.result ?? null, ts: now });
    }
  }

  private async flush() {
    this.lastFlush = Date.now(); // set first so a concurrent ensure() does not start a second flush
    const book = this.book;
    const rfq = this.rfq;
    this.book = [];
    this.rfq = [];
    this.lastFlush = Date.now();
    try {
      await writeStreamBundle(this.env, "kalshi-ws", book);
      await writeStreamBundle(this.env, "kalshi-rfq", rfq);
    } catch (e) {
      this.lastError = `flush: ${e}`;
      this.book = book.concat(this.book); // keep for the next attempt
      this.rfq = rfq.concat(this.rfq);
    }
    if (this.determined.length) {
      const d = this.determined;
      this.determined = [];
      await runBatches(
        this.env,
        d.map((x) => this.env.DB.prepare("UPDATE markets SET result=COALESCE(?, result), status='determined', updated_ms=? WHERE ticker=?").bind(x.result, x.ts, x.ticker)),
      );
    }
  }
}
