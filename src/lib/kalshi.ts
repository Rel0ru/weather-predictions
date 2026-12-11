// Kalshi REST client. Signs requests with the read-only key (Ed25519 or RSA-PSS).
// The account's keys are shared with other apps: callers pace requests (see `paced`).

let keyCache: { id: string; key: CryptoKey; alg: "ed25519" | "rsa" } | null = null;

function b64ToBytes(b64: string): Uint8Array {
  const clean = b64.replace(/-----[^-]+-----/g, "").replace(/\s+/g, "");
  const bin = atob(clean);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function bytesToB64(b: ArrayBuffer): string {
  let s = "";
  const u = new Uint8Array(b);
  for (let i = 0; i < u.length; i++) s += String.fromCharCode(u[i]);
  return btoa(s);
}

async function loadKey(env: Env) {
  if (keyCache && keyCache.id === env.KALSHI_API_KEY_ID) return keyCache;
  let der = b64ToBytes(env.KALSHI_PRIVATE_KEY_B64);
  // The secret may be base64 of a PEM file rather than of the DER body.
  const asText = new TextDecoder().decode(der);
  if (asText.includes("BEGIN")) der = b64ToBytes(asText);
  let key: CryptoKey;
  let alg: "ed25519" | "rsa";
  if (der.length < 100) {
    key = await crypto.subtle.importKey("pkcs8", der, { name: "Ed25519" }, false, ["sign"]);
    alg = "ed25519";
  } else {
    key = await crypto.subtle.importKey("pkcs8", der, { name: "RSA-PSS", hash: "SHA-256" }, false, ["sign"]);
    alg = "rsa";
  }
  keyCache = { id: env.KALSHI_API_KEY_ID, key, alg };
  return keyCache;
}

export async function kalshiAuthHeaders(env: Env, method: string, path: string): Promise<Record<string, string>> {
  const { id, key, alg } = await loadKey(env);
  const ts = String(Date.now());
  const msg = new TextEncoder().encode(ts + method.toUpperCase() + path.split("?")[0]);
  const sig =
    alg === "ed25519"
      ? await crypto.subtle.sign({ name: "Ed25519" }, key, msg)
      : await crypto.subtle.sign({ name: "RSA-PSS", saltLength: 32 }, key, msg);
  return {
    "KALSHI-ACCESS-KEY": id,
    "KALSHI-ACCESS-TIMESTAMP": ts,
    "KALSHI-ACCESS-SIGNATURE": bytesToB64(sig),
  };
}

export class KalshiError extends Error {
  constructor(
    public status: number,
    public body: string,
    public path: string,
  ) {
    super(`kalshi ${status} ${path}: ${body.slice(0, 200)}`);
  }
}

let lastCall = 0;
const MIN_GAP_MS = 220; // <= ~4.5 req/s from one isolate; the cron cadence keeps the average far lower

async function paced() {
  const wait = lastCall + MIN_GAP_MS - Date.now();
  if (wait > 0) await new Promise((r) => setTimeout(r, wait));
  lastCall = Date.now();
}

/** GET a Trade API v2 path (e.g. "/markets?..."); retries 429/5xx with backoff. */
export async function kalshiGet<T = any>(env: Env, path: string, opts: { auth?: boolean } = {}): Promise<T> {
  const url = env.KALSHI_REST + path;
  const fullPath = new URL(url).pathname;
  let lastErr: unknown;
  for (let attempt = 0; attempt < 4; attempt++) {
    await paced();
    const headers: Record<string, string> = { Accept: "application/json" };
    if (opts.auth !== false && env.KALSHI_API_KEY_ID) Object.assign(headers, await kalshiAuthHeaders(env, "GET", fullPath));
    const res = await fetch(url, { headers });
    const text = await res.text();
    if (res.ok) {
      const j = JSON.parse(text);
      if (j && j.error) throw new KalshiError(res.status, text, path);
      return j as T;
    }
    lastErr = new KalshiError(res.status, text, path);
    if (res.status === 429 || res.status >= 500) {
      await new Promise((r) => setTimeout(r, 1500 * (attempt + 1)));
      continue;
    }
    throw lastErr;
  }
  throw lastErr;
}

export function dollars(v: unknown): number | null {
  if (v === null || v === undefined || v === "") return null;
  const n = typeof v === "number" ? v : parseFloat(String(v));
  return Number.isFinite(n) ? n : null;
}

export function isoMs(v: unknown): number | null {
  if (!v) return null;
  const t = Date.parse(String(v));
  return Number.isFinite(t) ? t : null;
}
