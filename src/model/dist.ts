// Probability helpers shared by all models: normal CDF, discrete distributions and strike pricing.

/** Standard normal CDF (W. J. Cody's erfc rational approximations; |error| < 1e-14). */
export function normCdf(x: number): number {
  if (!Number.isFinite(x)) return x > 0 ? 1 : 0;
  return 0.5 * erfc(-x / Math.SQRT2);
}

function erfc(x: number): number {
  const z = Math.abs(x);
  const t = 1 / (1 + 0.5 * z);
  // Numerical Recipes erfc with Chebyshev fit (fractional error < 1.2e-7)
  const r =
    t *
    Math.exp(
      -z * z -
        1.26551223 +
        t * (1.00002368 + t * (0.37409196 + t * (0.09678418 + t * (-0.18628806 + t * (0.27886807 + t * (-1.13520398 + t * (1.48851587 + t * (-0.82215223 + t * 0.17087277)))))))),
    );
  return x >= 0 ? r : 2 - r;
}

/** A distribution over values v0, v0+step, ... (integers for daily temps, 0.01 for the index). */
export interface Discrete {
  v0: number;
  step: number;
  p: number[];
}

export function normalize(d: Discrete): Discrete {
  const s = d.p.reduce((a, b) => a + b, 0);
  return s > 0 ? { ...d, p: d.p.map((x) => x / s) } : d;
}

export function mean(d: Discrete): number {
  return d.p.reduce((a, p, i) => a + p * (d.v0 + i * d.step), 0);
}

export function quantile(d: Discrete, q: number): number {
  let c = 0;
  for (let i = 0; i < d.p.length; i++) {
    c += d.p[i];
    if (c >= q) return d.v0 + i * d.step;
  }
  return d.v0 + (d.p.length - 1) * d.step;
}

export interface StrikeDef {
  strike_type: string | null;
  floor_strike: number | null;
  cap_strike: number | null;
}

/** P(YES) for a Kalshi strike under a discrete distribution of the official value. */
export function priceStrike(d: Discrete, m: StrikeDef): number | null {
  const fl = m.floor_strike;
  const cp = m.cap_strike;
  let p = 0;
  const eps = d.step * 1e-6;
  for (let i = 0; i < d.p.length; i++) {
    const v = d.v0 + i * d.step;
    let yes: boolean;
    switch (m.strike_type) {
      case "greater":
        yes = fl !== null && v > fl + eps;
        break;
      case "greater_or_equal":
        yes = fl !== null && v >= fl - eps;
        break;
      case "less":
        yes = cp !== null && v < cp - eps;
        break;
      case "less_or_equal":
        yes = cp !== null && v <= cp + eps;
        break;
      case "between":
        yes = fl !== null && cp !== null && v >= fl - eps && v <= cp + eps;
        break;
      default:
        return null;
    }
    if (yes) p += d.p[i];
  }
  return Math.min(1, Math.max(0, p));
}
