// Raw archive: every distinct version of every input, stored with the time it first arrived.
// Bodies go to R2 as gzip JSONL bundles; D1 records (item_key, sha256) -> bundle.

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

/** Returns only items whose content differs from the latest stored version, then archives them. */
export async function archiveNew(
  env: Env,
  source: string,
  items: RawItem[],
  arrivedMs = Date.now(),
): Promise<StoredItem[]> {
  if (!items.length) return [];
  const hashed = await Promise.all(
    items.map(async (it) => ({ ...it, sha256: await sha256Hex(stableStringify(it.body)), arrived_ms: arrivedMs })),
  );
  // de-duplicate within the batch
  const byKey = new Map<string, StoredItem>();
  for (const h of hashed) byKey.set(h.key, h);
  const uniq = [...byKey.values()];
  const latest = new Map<string, string>();
  for (let i = 0; i < uniq.length; i += CHUNK) {
    const part = uniq.slice(i, i + CHUNK);
    const q = `SELECT item_key, sha256 FROM raw_latest WHERE item_key IN (${part.map(() => "?").join(",")})`;
    const r = await env.DB.prepare(q)
      .bind(...part.map((p) => p.key))
      .all<{ item_key: string; sha256: string }>();
    for (const row of r.results) latest.set(row.item_key, row.sha256);
  }
  const fresh = uniq.filter((u) => latest.get(u.key) !== u.sha256);
  if (!fresh.length) return [];
  await writeBundle(env, source, fresh);
  return fresh;
}

/** Writes items to one R2 bundle and indexes them; no de-duplication. */
export async function writeBundle(env: Env, source: string, items: StoredItem[]): Promise<string> {
  const now = Date.now();
  const r2Key = bundleKey(source, now);
  const lines = items
    .map((it) =>
      JSON.stringify({ k: it.key, h: it.sha256, a: it.arrived_ms, p: it.published_ms ?? null, u: it.url ?? null, b: it.body }),
    )
    .join("\n");
  const gz = await gzip(lines + "\n");
  await env.RAW.put(r2Key, gz, {
    httpMetadata: { contentType: "application/x-ndjson", contentEncoding: "gzip" },
    customMetadata: { source, items: String(items.length) },
  });
  const stmts: D1PreparedStatement[] = [
    env.DB.prepare("INSERT OR REPLACE INTO raw_bundles (r2_key, source, created_ms, items, bytes) VALUES (?,?,?,?,?)").bind(
      r2Key,
      source,
      now,
      items.length,
      gz.byteLength,
    ),
  ];
  for (const it of items) {
    stmts.push(
      env.DB.prepare(
        "INSERT OR IGNORE INTO raw_items (item_key, sha256, arrived_ms, published_ms, r2_key) VALUES (?,?,?,?,?)",
      ).bind(it.key, it.sha256, it.arrived_ms, it.published_ms ?? null, r2Key),
    );
    stmts.push(
      env.DB.prepare(
        "INSERT INTO raw_latest (item_key, sha256, arrived_ms) VALUES (?,?,?) ON CONFLICT(item_key) DO UPDATE SET sha256=excluded.sha256, arrived_ms=excluded.arrived_ms",
      ).bind(it.key, it.sha256, it.arrived_ms),
    );
  }
  await runBatches(env, stmts);
  return r2Key;
}

/** Writes a stream bundle (e.g. WebSocket messages) without per-item index rows. */
export async function writeStreamBundle(env: Env, source: string, lines: string[]): Promise<string | null> {
  if (!lines.length) return null;
  const now = Date.now();
  const r2Key = bundleKey(source, now);
  const gz = await gzip(lines.join("\n") + "\n");
  await env.RAW.put(r2Key, gz, {
    httpMetadata: { contentType: "application/x-ndjson", contentEncoding: "gzip" },
    customMetadata: { source, items: String(lines.length) },
  });
  await env.DB.prepare("INSERT OR REPLACE INTO raw_bundles (r2_key, source, created_ms, items, bytes) VALUES (?,?,?,?,?)")
    .bind(r2Key, source, now, lines.length, gz.byteLength)
    .run();
  return r2Key;
}

export async function runBatches(env: Env, stmts: D1PreparedStatement[], size = 80): Promise<void> {
  for (let i = 0; i < stmts.length; i += size) await env.DB.batch(stmts.slice(i, i + size));
}
