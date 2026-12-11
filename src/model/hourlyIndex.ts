// Hourly index nowcast (fit in research/fit_hourly.py):
//   V(H) = I(t) + a + b * trend30 * (L/30) + c * clim + eps,  eps ~ Normal(0, sigma_L)
// I(t): latest published index value; trend30: its change over 30 minutes; clim: recent mean change from
// the same minute to the top of the hour. Values are reported to 0.01 F.
import params from "./params/hourly_index.json";
import { Discrete, normCdf, normalize } from "./dist";

export interface HourlyFeatures {
  city: string;
  lead_min: number;
  it: number;
  trend: number;
  clim: number;
  hour_utc: number;
}

function leadKey(L: number): string {
  const leads = params.leads as number[];
  let best = leads[0];
  for (const l of leads) if (Math.abs(l - L) < Math.abs(best - L)) best = l;
  return String(best);
}

export function climFor(city: string, hourUtc: number, leadMin: number): number {
  const tab = (params.clim as Record<string, Record<string, number>>)[city] ?? {};
  return tab[`${hourUtc}:${leadKey(leadMin)}`] ?? 0;
}

export function hourlyDistribution(f: HourlyFeatures): Discrete {
  const [a, b, c, sigRaw] = (params.by_lead as Record<string, number[]>)[leadKey(Math.max(1, f.lead_min))];
  // Inside the last few minutes the value is nearly known; never let sigma collapse below the lattice step.
  const sig = Math.max(0.05, sigRaw);
  const mu = f.it + a + b * f.trend * (Math.max(f.lead_min, 0) / 30) + c * f.clim;
  const step = 0.01;
  const lo = Math.round((mu - 5 * sig) / step) * step;
  const n = Math.round((10 * sig) / step) + 1;
  const p: number[] = [];
  for (let i = 0; i < n; i++) {
    const v = lo + i * step;
    p.push(normCdf((v + step / 2 - mu) / sig) - normCdf((v - step / 2 - mu) / sig));
  }
  return normalize({ v0: +lo.toFixed(2), step, p });
}
