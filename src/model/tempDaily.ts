// Daily high/low model (fit in research/fit_temp.py; keep both in step — test/model.test.ts checks parity).
//
// In s-space (s=+1 highs, -1 lows) the official value is H = round(max(O, R)):
//   O = observed extreme so far = m0 + delta (delta from an empirical table by observation source),
//   R = extreme over the rest of the climate day ~ Normal(mu, sigma) around NBM guidance.
import params from "./params/temp_daily.json";
import { columnAt, NbmBlock, tempSeries } from "./nbm";
import { Discrete, normCdf, normalize } from "./dist";

export type TempKind = "high" | "low";

export interface TempFeatures {
  kind: TempKind;
  h_to_end: number;
  has_r: boolean;
  fh: number; // s-space
  dtx: number;
  dp: number;
  sd: number;
  m0: number | null; // s-space whole degrees
  osrc: "g6" | "t" | null;
  // for display
  f_extreme: number | null;
  txn: number | null;
  p50: number | null;
  obs_extreme_f: number | null;
}

export interface ObsInput {
  tgroup: Array<[number, number]>; // [report ms, temp C] (T-group or whole-degree body temp)
  max6: Array<[number, number]>; // [report ms, C]
  min6: Array<[number, number]>;
}

const F = (c: number) => (c * 9) / 5 + 32;

export function buildTempFeatures(
  kind: TempKind,
  tMs: number,
  startMs: number,
  endMs: number,
  nbh: NbmBlock | null,
  nbs: NbmBlock | null,
  nbp: NbmBlock | null,
  obs: ObsInput,
): TempFeatures {
  const s = kind === "high" ? 1 : -1;
  const hourly = tempSeries(nbh);
  const lastH = hourly.length ? hourly[hourly.length - 1][0] : 0;
  const fc = hourly.concat(tempSeries(nbs).filter((x) => x[0] > lastH));
  const lo = Math.max(tMs, startMs);
  const win = fc.filter((x) => x[0] >= lo && x[0] < endMs);
  let ext: [number, number, number] | null = null;
  for (const w of win) if (!ext || (kind === "high" ? w[1] > ext[1] : w[1] < ext[1])) ext = w;
  const H12 = 12 * 3600_000;
  const txnCol =
    kind === "high"
      ? columnAt(nbs, ["TXN", "XND"], (v) => new Date(v).getUTCHours() === 0 && v >= startMs + H12 && v <= endMs)
      : columnAt(nbs, ["TXN", "XND"], (v) => new Date(v).getUTCHours() === 12 && v >= startMs && v <= startMs + H12);
  const pCol =
    kind === "high"
      ? columnAt(nbp, ["TXNP1", "TXNP5", "TXNP9"], (v) => new Date(v).getUTCHours() === 0 && v >= startMs + H12 && v <= endMs)
      : columnAt(nbp, ["TXNP1", "TXNP5", "TXNP9"], (v) => new Date(v).getUTCHours() === 12 && v >= startMs && v <= startMs + H12);
  const cutoff = tMs - 120_000;
  const temps = obs.tgroup.filter(([ms]) => ms >= startMs && ms < cutoff).map(([, c]) => c);
  const g6src = kind === "high" ? obs.max6 : obs.min6;
  const g6 = g6src.filter(([ms]) => ms >= startMs + 6 * 3600_000 && ms < Math.min(endMs, cutoff)).map(([, c]) => c);
  const obsX = temps.length ? F(kind === "high" ? Math.max(...temps) : Math.min(...temps)) : null;
  const g6X = g6.length ? F(kind === "high" ? Math.max(...g6) : Math.min(...g6)) : null;

  const o = [obsX, g6X].filter((v): v is number => v !== null);
  const m0 = o.length ? Math.floor(Math.max(...o.map((v) => s * v)) + 0.5) : null;
  const osrc = !o.length ? null : g6X !== null && (obsX === null || s * g6X >= s * obsX) ? "g6" : "t";
  const txn = txnCol.TXN ?? null;
  const xnd = txnCol.XND ?? null;
  const p1 = pCol.TXNP1 ?? null,
    p5 = pCol.TXNP5 ?? null,
    p9 = pCol.TXNP9 ?? null;
  const hSinceStart = (tMs - startMs) / 3.6e6;
  let fh: number | null = ext ? ext[1] : null;
  const tsd = ext ? ext[2] : null;
  let hasR = fh !== null || (txn !== null && hSinceStart < 0);
  if (fh === null && txn !== null) fh = txn;
  hasR = hasR && fh !== null;
  const sds = [tsd, xnd, p1 !== null && p9 !== null ? (p9 - p1) / 2.563 : null].filter((v): v is number => v !== null);
  const sd = sds.length ? Math.max(...sds) : 2;
  return {
    kind,
    h_to_end: (endMs - tMs) / 3.6e6,
    has_r: hasR,
    fh: fh !== null ? s * fh : 0,
    dtx: txn !== null && fh !== null ? s * txn - s * fh : 0,
    dp: p5 !== null && txn !== null ? s * p5 - s * txn : 0,
    sd,
    m0,
    osrc,
    f_extreme: ext ? ext[1] : null,
    txn,
    p50: p5,
    obs_extreme_f: o.length ? (kind === "high" ? Math.max(...o) : Math.min(...o)) : null,
  };
}

function bucket(h: number): number {
  const b = params.buckets;
  for (let i = 0; i < b.length - 1; i++) if (h >= b[i] && h < b[i + 1]) return i;
  return b.length - 2;
}

/** Distribution of the official whole-degree value. */
export function tempDistribution(f: TempFeatures): Discrete {
  const p = params[f.kind];
  const [a, b, c, e, k] = p.by_lead[bucket(f.h_to_end)];
  const dtab = f.osrc ? (p.delta as Record<string, number[]>)[f.osrc] : [1, 0, 0, 0];
  const cO = (kk: number) => {
    if (f.m0 === null) return 1;
    let acc = 0;
    for (let j = 0; j < 4; j++) if (f.m0 + j <= kk) acc += dtab[j];
    return acc;
  };
  const mu = a + f.fh + b * f.dtx + c * f.dp;
  const sig = Math.sqrt(e * e + (k * f.sd) ** 2);
  const center = f.has_r ? Math.round(Math.max(mu, f.m0 ?? -Infinity)) : (f.m0 ?? Math.round(mu));
  const lo = center - 40,
    hi = center + 40;
  const ps: number[] = [];
  for (let kk = lo; kk <= hi; kk++) {
    const FR = f.has_r ? normCdf((kk + 0.5 - mu) / sig) : 1;
    const FRm = f.has_r ? normCdf((kk - 0.5 - mu) / sig) : 1;
    ps.push(Math.min(1, Math.max(1e-9, cO(kk) * FR - cO(kk - 1) * FRm)));
  }
  // s-space -> temperature space
  if (f.kind === "high") return normalize({ v0: lo, step: 1, p: ps });
  return normalize({ v0: -hi, step: 1, p: ps.slice().reverse() });
}
