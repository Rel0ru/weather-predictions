// National Blend of Models station text bulletins (NBH hourly, NBS short-range, NBE/NBX extended,
// NBP probabilistic percentiles) from the NOAA open-data bucket on AWS. We keep the station blocks we
// need, with S3 LastModified (publication) and our first-seen time (arrival).
import { nbmStations } from "../config/stations";
import { gzip } from "../lib/raw";

const BUCKET = "https://noaa-nbm-grib2-pds.s3.amazonaws.com";
export const NBM_PRODUCTS = ["nbh", "nbs", "nbp", "nbe", "nbx"] as const;

interface S3Obj {
  key: string;
  lastModified: string;
  etag: string;
  size: number;
}

async function listPrefix(prefix: string): Promise<S3Obj[]> {
  const res = await fetch(`${BUCKET}/?list-type=2&prefix=${encodeURIComponent(prefix)}`);
  if (!res.ok) throw new Error(`s3 list ${res.status}`);
  const xml = await res.text();
  const out: S3Obj[] = [];
  for (const m of xml.matchAll(/<Contents>([\s\S]*?)<\/Contents>/g)) {
    const c = m[1];
    const g = (tag: string) => c.match(new RegExp(`<${tag}>([^<]*)</${tag}>`))?.[1] ?? "";
    out.push({ key: g("Key"), lastModified: g("LastModified"), etag: g("ETag").replace(/&quot;/g, ""), size: +g("Size") });
  }
  return out;
}

const HEADER = /^\s*([A-Z0-9]{3,5})\s+NBM\s+(?:V[\d.]+\s+)?(NBH|NBS|NBE|NBP|NBX)\s+GUIDANCE/;

/** Streams a bulletin and returns the raw text block for each wanted station. */
export async function extractBlocks(body: ReadableStream<Uint8Array>, wanted: Set<string>): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  const reader = body.pipeThrough(new TextDecoderStream()).getReader();
  let buf = "";
  let cur: string | null = null;
  let lines: string[] = [];
  const flush = () => {
    if (cur && wanted.has(cur)) out[cur] = lines.join("\n");
  };
  for (;;) {
    const { done, value } = await reader.read();
    if (value) buf += value;
    let idx: number;
    while ((idx = buf.indexOf("\n")) >= 0) {
      const line = buf.slice(0, idx);
      buf = buf.slice(idx + 1);
      const h = line.length < 80 && line.includes("NBM") ? line.match(HEADER) : null;
      if (h) {
        flush();
        cur = h[1];
        lines = [line];
      } else if (cur && wanted.has(cur)) {
        lines.push(line);
      }
    }
    if (done) break;
  }
  if (buf && cur && wanted.has(cur)) lines.push(buf);
  flush();
  return out;
}

function cycleOf(key: string): { product: string; cycleMs: number } | null {
  const m = key.match(/blend\.(\d{4})(\d{2})(\d{2})\/(\d{2})\/text\/blend_(nb[a-z])tx\.t\d{2}z$/);
  if (!m) return null;
  return { product: m[5], cycleMs: Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4]) };
}

export async function collectNbm(env: Env, maxFiles = 3): Promise<unknown> {
  const now = Date.now();
  const wanted = new Set(nbmStations());
  const objs: S3Obj[] = [];
  for (const back of [0, 1, 2]) {
    const d = new Date(now - back * 3600_000);
    const ds = `${d.getUTCFullYear()}${String(d.getUTCMonth() + 1).padStart(2, "0")}${String(d.getUTCDate()).padStart(2, "0")}`;
    const hh = String(d.getUTCHours()).padStart(2, "0");
    objs.push(...(await listPrefix(`blend.${ds}/${hh}/text/`)));
  }
  const cands = objs
    .map((o) => ({ o, c: cycleOf(o.key) }))
    .filter((x): x is { o: S3Obj; c: { product: string; cycleMs: number } } => !!x.c && (NBM_PRODUCTS as readonly string[]).includes(x.c.product));
  const done = new Set<string>();
  if (cands.length) {
    const r = await env.DB.prepare(`SELECT product, cycle_ms FROM nbm_files WHERE cycle_ms >= ?`)
      .bind(Math.min(...cands.map((x) => x.c.cycleMs)))
      .all<{ product: string; cycle_ms: number }>();
    for (const row of r.results) done.add(`${row.product}:${row.cycle_ms}`);
  }
  // Newest cycles first; hourly guidance before the rest.
  const order = ["nbh", "nbs", "nbp", "nbe", "nbx"];
  const todo = cands
    .filter((x) => !done.has(`${x.c.product}:${x.c.cycleMs}`))
    .sort((a, b) => b.c.cycleMs - a.c.cycleMs || order.indexOf(a.c.product) - order.indexOf(b.c.product))
    .slice(0, maxFiles);
  const stored: string[] = [];
  for (const { o, c } of todo) {
    const res = await fetch(`${BUCKET}/${o.key}`);
    if (!res.ok || !res.body) continue;
    const blocks = await extractBlocks(res.body, wanted);
    const arrived = Date.now();
    const d = new Date(c.cycleMs);
    const r2Key = `nbm/${c.product}/${d.toISOString().slice(0, 10)}/${String(d.getUTCHours()).padStart(2, "0")}.json.gz`;
    const doc = { s3_key: o.key, etag: o.etag, s3_last_modified: o.lastModified, size: o.size, first_seen_ms: arrived, blocks };
    await env.RAW.put(r2Key, await gzip(JSON.stringify(doc)), {
      httpMetadata: { contentType: "application/json", contentEncoding: "gzip" },
    });
    await env.DB.prepare(
      `INSERT OR IGNORE INTO nbm_files (product, cycle_ms, s3_key, etag, s3_last_modified_ms, bytes, stations, r2_key, first_seen_ms)
       VALUES (?,?,?,?,?,?,?,?,?)`,
    )
      .bind(c.product, c.cycleMs, o.key, o.etag, Date.parse(o.lastModified), o.size, Object.keys(blocks).length, r2Key, arrived)
      .run();
    stored.push(`${c.product}@${d.toISOString().slice(0, 13)}:${Object.keys(blocks).length}`);
  }
  return { listed: cands.length, stored };
}
