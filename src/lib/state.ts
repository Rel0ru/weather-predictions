export interface CollectorState {
  name: string;
  last_run_ms: number | null;
  last_ok_ms: number | null;
  cursor: string | null;
  last_error: string | null;
  stats: string | null;
}

export async function getState(env: Env, name: string): Promise<CollectorState | null> {
  return await env.DB.prepare("SELECT * FROM collector_state WHERE name=?").bind(name).first<CollectorState>();
}

export async function getCursor<T>(env: Env, name: string, fallback: T): Promise<T> {
  const s = await getState(env, name);
  if (!s?.cursor) return fallback;
  try {
    return JSON.parse(s.cursor) as T;
  } catch {
    return fallback;
  }
}

export async function setState(
  env: Env,
  name: string,
  patch: { ok?: boolean; error?: string | null; cursor?: unknown; stats?: unknown },
): Promise<void> {
  const now = Date.now();
  await env.DB.prepare(
    `INSERT INTO collector_state (name, last_run_ms, last_ok_ms, cursor, last_error, stats) VALUES (?1, ?2, ?3, ?4, ?5, ?6)
     ON CONFLICT(name) DO UPDATE SET
       last_run_ms = ?2,
       last_ok_ms = COALESCE(?3, last_ok_ms),
       cursor = COALESCE(?4, cursor),
       last_error = ?5,
       stats = COALESCE(?6, stats)`,
  )
    .bind(
      name,
      now,
      patch.ok ? now : null,
      patch.cursor === undefined ? null : JSON.stringify(patch.cursor),
      patch.error ?? null,
      patch.stats === undefined ? null : JSON.stringify(patch.stats),
    )
    .run();
}

/** Runs a collector, recording success/failure; never throws. Successes are recorded only when `persist`
 *  (D1 row writes are metered; per-minute collectors persist every 5 minutes); failures always are. */
export async function runCollector(env: Env, name: string, fn: () => Promise<unknown>, persist = true): Promise<void> {
  try {
    const stats = await fn();
    if (persist) await setState(env, name, { ok: true, error: null, stats });
  } catch (e) {
    const msg = e instanceof Error ? `${e.message}\n${e.stack ?? ""}` : String(e);
    console.error(`collector ${name} failed`, msg);
    try {
      await setState(env, name, { error: msg.slice(0, 2000) });
    } catch {}
  }
}
