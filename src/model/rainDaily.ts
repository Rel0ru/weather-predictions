// Daily rain model (fit in research/fit_rain.py): P(CLI precipitation >= 0.01" on the climate day).
//   rain already observed today -> q_obs
//   otherwise logit P = a_L + b_L * logit(1 - prod(1 - PoP)) + c_L * logit(max PoP)
// over NBH hourly PoP (P01, hour ending at valid time) and NBS 6-hour PoP (P06) beyond NBH's range.
import params from "./params/rain_daily.json";
import type { NbmBlock } from "./nbm";
import type { Discrete } from "./dist";

export interface RainFeatures {
  h_to_end: number;
  so_far: number;
  p01: number[];
  p06: number[];
}

const lg = (p: number) => {
  const q = Math.min(Math.max(p, 0.005), 0.995);
  return Math.log(q / (1 - q));
};

export function buildRainFeatures(tMs: number, startMs: number, endMs: number, nbh: NbmBlock | null, nbs: NbmBlock | null, precipObs: Array<[number, number]>): RainFeatures {
  const lo = Math.max(tMs, startMs);
  const hp: Array<[number, number]> = [];
  if (nbh?.data.P01) nbh.valid.forEach((v, i) => nbh.data.P01[i] !== null && hp.push([v, nbh.data.P01[i] as number]));
  const lastH = hp.length ? hp[hp.length - 1][0] : 0;
  const p01 = hp.filter(([v]) => v > lo && v <= endMs).map(([, p]) => p);
  const p06: number[] = [];
  if (nbs?.data.P06)
    nbs.valid.forEach((v, i) => {
      const p = nbs.data.P06[i];
      if (p !== null && v > Math.max(lastH, lo) && v - 6 * 3600_000 < endMs) p06.push(p);
    });
  const so_far = precipObs.filter(([ms]) => ms > startMs && ms < tMs - 120_000).reduce((a, [, p]) => a + p, 0);
  return { h_to_end: (endMs - tMs) / 3.6e6, so_far, p01, p06 };
}

export function rainProbability(f: RainFeatures): number {
  if (f.so_far >= 0.01) return params.q_obs;
  const b = params.buckets;
  let L = b.length - 2;
  for (let i = 0; i < b.length - 1; i++) if (f.h_to_end >= b[i] && f.h_to_end < b[i + 1]) L = i;
  const [a, bb, c] = params.by_lead[L];
  let q = 1;
  for (const p of f.p01.concat(f.p06)) q *= 1 - p / 100;
  const mx = Math.max(0, ...f.p01.concat(f.p06).map((p) => p / 100));
  const z = a + bb * lg(1 - q) + c * lg(mx);
  return 1 / (1 + Math.exp(-z));
}

/** Two-point distribution over the outcome "measurable precipitation" (0 = no, 1 = yes). */
export function rainDistribution(p: number): Discrete {
  return { v0: 0, step: 0.01, p: [1 - p, p] };
}
