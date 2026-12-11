// Raw archive: every distinct version of every input, stored with the time it first arrived.
// R2 holds the archive (gzip JSONL bundles under raw/<source>/YYYY/MM/DD/, one line per item with its
// arrival time). D1 holds only the dedupe state (`raw_latest`, one row per item) for low-volume sources;
// high-volume sources dedupe against their own parsed tables or a cursor. D1 row writes are metered,
// so nothing here writes per-version index rows.

export interface RawItem {
  key: string; // stable identity of the logical item
  body: unknown; // exact payload (string or JSON value) as received
  url?: string;
  published_ms?: number | null; // source's own timestamp when it has one
}

export interface StoredItem extends RawItem {
  sha256: string;
  arrived_ms: number;
}

export async function sha256Hex(data: string | ArrayBuffer | Uint8Array): Promise<string> {
  const bytes = typeof data === "string" ? new TextEncoder().encode(data) : data;
  const d = await crypto.subtle.digest("SHA-256", bytes);
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export function stableStringify(v: unknown): string {
  if (typeof v === "string") return v;
  return JSON.stringify(v);
}

export async function gzip(text: string): Promise<Uint8Array> {
  const cs = new CompressionStream("gzip");
  const stream = new Blob([text]).stream().pipeThrough(cs);
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

export async function gunzip(data: ArrayBuffer | Uint8Array): Promise<string> {
  const ds = new DecompressionStream("gzip");
  const stream = new Blob([data]).stream().pipeThrough(ds);
  return await new Response(stream).text();
}

function pad(n: number, w = 2) {
  return String(n).padStart(w, "0");
}

export function bundleKey(source: string, ms: number): string {
  const d = new Date(ms);
  const rand = crypto.randomUUID().slice(0, 8);
  return `raw/${source}/${d.getUTCFullYear()}/${pad(d.getUTCMonth() + 1)}/${pad(d.getUTCDate())}/${pad(d.getUTCHours())}${pad(d.getUTCMinutes())}${pad(d.getUTCSeconds())}-${rand}.jsonl.gz`;
}

const CHUNK = 90; // D1 allows 100 bound parameters per statement

export async function hashItems(items: RawItem[], arrivedMs = Date.now()): Promise<StoredItem[]> {
  return await Promise.all(items.map(async (it) => ({ ...it, sha256: await sha256Hex(stableStringify(it.body)), arrived_ms: arrivedMs })));
}

/** Returns only items whose content differs from the latest stored version, then archives them to R2
 *  and records the new latest hash (one D1 row write per changed item). */
export async function archiveNew(env: Env, source: string, items: RawItem[], arrivedMs = Date.now()): Promise<StoredItem[]> {
  if (!items.length) return [];
  const byKey = new Map<string, StoredItem>();
  for (const h of await hashItems(items, arrivedMs)) byKey.set(h.key, h);
  const uniq = [...byKey.values()];
  const latest = new Map<string, string>();
  for (let i = 0; i < uniq.length; i += CHUNK) {
    const part = uniq.slice(i, i + CHUNK);
    const r = await env.DB.prepare(`SELECT item_key, sha256 FROM raw_latest WHERE item_key IN (${part.map(() => "?").join(",")})`)
      .bind(...part.map((p) => p.key))
      .all<{ item_key: string; sha256: string }>();
    for (const row of r.results) latest.set(row.item_key, row.sha256);
  }
  const fresh = uniq.filter((u) => latest.get(u.key) !== u.sha256);
  if (!fresh.length) return [];
  await writeBundle(env, source, fresh);
  await runBatches(
    env,
    fresh.map((it) =>
      env.DB.prepare(
        "INSERT INTO raw_latest (item_key, sha256, arrived_ms) VALUES (?,?,?) ON CONFLICT(item_key) DO UPDATE SET sha256=excluded.sha256, arrived_ms=excluded.arrived_ms",
      ).bind(it.key, it.sha256, it.arrived_ms),
    ),
  );
  return fresh;
}

/** Writes items to one R2 bundle (no D1 writes). */
export async function writeBundle(env: Env, source: string, items: StoredItem[]): Promise<string | null> {
  if (!items.length) return null;
  const lines = items.map((it) => JSON.stringify({ k: it.key, h: it.sha256, a: it.arrived_ms, p: it.published_ms ?? null, u: it.url ?? null, b: it.body }));
  return await writeStreamBundle(env, source, lines);
}

/** Writes pre-serialized JSONL lines (e.g. WebSocket messages with receipt times) to one R2 bundle. */
export async function writeStreamBundle(env: Env, source: string, lines: string[]): Promise<string | null> {
  if (!lines.length) return null;
  const r2Key = bundleKey(source, Date.now());
  const gz = await gzip(lines.join("\n") + "\n");
  await env.RAW.put(r2Key, gz, {
    httpMetadata: { contentType: "application/x-ndjson", contentEncoding: "gzip" },
    customMetadata: { source, items: String(lines.length) },
  });
  return r2Key;
}

export async function runBatches(env: Env, stmts: D1PreparedStatement[], size = 80): Promise<void> {
  for (let i = 0; i < stmts.length; i += size) await env.DB.batch(stmts.slice(i, i + size));
}
