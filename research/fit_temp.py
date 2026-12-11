"""Fits the daily high/low model and evaluates it out of sample.

Model (in s-space, s=+1 for highs, -1 for lows, so a low is a "max" of -T):
  H = max(O, R) rounded to a whole degree, where
  O = observed extreme so far: m0 + delta, m0 = round(max(T-group obs, in-day 6h group)), delta from an
      empirical table (hourly readings miss the true extreme by 0-3 F),
  R = extreme over the rest of the climate day ~ Normal(mu, sigma):
      mu    = a_L + f_h + b_L * (f_txn - f_h) + c_L * (p50 - f_txn)
      sigma = sqrt(e_L^2 + (k_L * sd)^2), sd = max(TSD, XND, NBP (p90-p10)/2.563)
  with parameters per lead bucket L (hours to the end of the climate day).
P(H <= k) = P(m0 + delta <= k) * Phi((k + 0.5 - mu) / sigma).
Writes src/model/params/temp_daily.json and prints out-of-sample scores vs climatology.
"""
import collections, json, math, os, sys
import numpy as np
from scipy.optimize import minimize
from scipy.stats import norm

D = os.path.join(os.path.dirname(__file__), '..', 'data')
OUT = os.path.join(os.path.dirname(__file__), '..', 'src', 'model', 'params', 'temp_daily.json')
BUCKETS = [0, 3, 6, 9, 12, 15, 18, 21, 24, 30, 36, 42, 60]
SPLIT = sys.argv[1] if len(sys.argv) > 1 else '2026-09-15'


def bucket(h):
    for i in range(len(BUCKETS) - 1):
        if BUCKETS[i] <= h < BUCKETS[i + 1]: return i
    return len(BUCKETS) - 2


def rows(kind):
    s = 1 if kind == 'high' else -1
    out = []
    for line in open(f'{D}/features_temp.jsonl'):
        r = json.loads(line)
        fh = r['f_hmax'] if kind == 'high' else r['f_hmin']
        tsd = r['tsd_hmax'] if kind == 'high' else r['tsd_hmin']
        txn = r['txn_hi'] if kind == 'high' else r['txn_lo']
        xnd = r['xnd_hi'] if kind == 'high' else r['xnd_lo']
        p = r['p_hi'] if kind == 'high' else r['p_lo']
        obs = r['obs_max_f'] if kind == 'high' else r['obs_min_f']
        g6 = r['g6_max_f'] if kind == 'high' else r['g6_min_f']
        y = r[kind]
        o = [v for v in (obs, g6) if v is not None]
        m0 = math.floor(max(s * v for v in o) + 0.5) if o else None
        osrc = None if not o else ('g6' if (g6 is not None and (obs is None or s * g6 >= s * obs)) else 't')
        has_r = fh is not None or (txn is not None and r['h_since_start'] < 0)
        if fh is None and txn is not None: fh = txn
        sd = max([v for v in (tsd, xnd, (p[2] - p[0]) / 2.563 if p and None not in p else None) if v is not None] or [2])
        out.append(dict(
            station=r['station'], date=r['date'], t=r['t'], L=bucket(r['h_to_end']), h_to_end=r['h_to_end'],
            has_r=has_r and fh is not None,
            fh=s * fh if fh is not None else 0.0,
            dtx=(s * txn - s * fh) if (txn is not None and fh is not None) else 0.0,
            dp=(s * p[1] - s * txn) if (p and p[1] is not None and txn is not None) else 0.0,
            sd=sd, m0=m0, osrc=osrc, y=s * y, clim=(s * r[f'{kind}_normal']) if r.get(f'{kind}_normal') is not None else None,
        ))
    return out


def delta_table(rs):
    """P(final - m0 = j), j=0..3, by source of m0 ('g6' 6-hour group, 't' hourly T-groups), estimated from
    decisions where the rest of the day cannot matter (forecast for the remaining window well below m0)."""
    out = {}
    for src in ('g6', 't'):
        c = collections.Counter()
        for r in rs:
            if r['m0'] is None or r['osrc'] != src: continue
            if r['has_r'] and r['fh'] + 4 > r['m0']: continue
            c[min(max(r['y'] - r['m0'], 0), 3)] += 1
        tot = sum(c.values()) or 1
        out[src] = [c[j] / tot for j in range(4)]
    return out


def cdf_O(k, m0, dtab, src=None):
    """P(m0 + delta <= k)."""
    if m0 is None: return np.ones_like(k, dtype=float)
    out = np.zeros_like(k, dtype=float)
    for j, p in enumerate(dtab[src]):
        out += p * (m0 + j <= k)
    return out


def pmf(r, prm, dtab, ks):
    a, b, c, e, kk = prm
    if r['has_r']:
        mu = a + r['fh'] + b * r['dtx'] + c * r['dp']
        sig = math.sqrt(e * e + (kk * r['sd']) ** 2)
        FR = norm.cdf((ks + 0.5 - mu) / sig)
        FRm = norm.cdf((ks - 0.5 - mu) / sig)
    else:
        FR = np.ones_like(ks, dtype=float); FRm = FR
    P = cdf_O(ks, r['m0'], dtab, r['osrc']) * FR - cdf_O(ks - 1, r['m0'], dtab, r['osrc']) * FRm
    return np.clip(P, 1e-9, 1)


def fit_bucket(rs, dtab):
    rs = [r for r in rs if r['has_r']]
    if len(rs) < 50: return [0, 0, 0, 2, 1]
    y = np.array([r['y'] for r in rs], float)
    fh = np.array([r['fh'] for r in rs], float); dtx = np.array([r['dtx'] for r in rs], float)
    dp = np.array([r['dp'] for r in rs], float); sd = np.array([r['sd'] for r in rs], float)
    m0 = np.array([r['m0'] if r['m0'] is not None else -1e9 for r in rs], float)
    tabs = np.array([dtab[r['osrc']] if r['m0'] is not None else [1, 0, 0, 0] for r in rs])
    cO = sum(tabs[:, j] * (m0 + j <= y) for j in range(4)); cOm = sum(tabs[:, j] * (m0 + j <= y - 1) for j in range(4))
    prior = np.array([0.5, 0.5, 0.5, 1.5, 0.8])
    def nll(x):
        a, b, c, e, kk = x
        mu = a + fh + b * dtx + c * dp
        sig = np.sqrt(e * e + (kk * sd) ** 2)
        P = cO * norm.cdf((y + 0.5 - mu) / sig) - cOm * norm.cdf((y - 0.5 - mu) / sig)
        return -np.mean(np.log(np.clip(P, 1e-9, 1))) + 1e-3 * np.sum((x - prior) ** 2)
    res = minimize(nll, prior, method='L-BFGS-B', bounds=[(-6, 6), (0, 1.5), (0, 1.5), (0.3, 8), (0, 3)])
    x = res.x
    return [float(v) for v in x]


def score(rs, predict):
    ll = br = 0.0; n = 0
    for r in rs:
        ks = np.arange(r['y'] - 40, r['y'] + 41)
        P = predict(r, ks); P = P / P.sum()
        ll -= math.log(max(P[40], 1e-9))
        # Brier over 2-degree brackets around the truth (market-like bins)
        cdf = np.cumsum(P)
        for th in range(-6, 7, 2):
            p_above = 1 - cdf[40 + th]
            br += (p_above - (r['y'] > r['y'] + th)) ** 2
        n += 1
    return ll / n, br / (n * 7)


def main():
    params = {'buckets': BUCKETS, 'split': SPLIT}
    for kind in ('high', 'low'):
        rs = rows(kind)
        train = [r for r in rs if r['date'] < SPLIT]
        test = [r for r in rs if r['date'] >= SPLIT]
        dtab = delta_table(train)
        by = collections.defaultdict(list)
        for r in train: by[r['L']].append(r)
        prm = {L: fit_bucket(by[L], dtab) for L in range(len(BUCKETS) - 1)}
        # climatology: Normal(CLI normal, sd by month of anomalies in train)
        anom = collections.defaultdict(list)
        for r in train:
            if r['clim'] is not None: anom[r['date'][5:7]].append(r['y'] - r['clim'])
        csd = {m: float(np.std(v)) for m, v in anom.items()}
        cbias = {m: float(np.mean(v)) for m, v in anom.items()}
        def model(r, ks, prm=prm): return pmf(r, prm[r['L']], dtab, ks)
        def clim(r, ks):
            m = r['date'][5:7]; sd = csd.get(m, 8.0); mu = (r['clim'] or r['y']) + cbias.get(m, 0)
            return np.clip(norm.cdf((ks + 0.5 - mu) / sd) - norm.cdf((ks - 0.5 - mu) / sd), 1e-9, 1)
        tests = [r for r in test if r['clim'] is not None]
        print(f'{kind}: train {len(train)} test {len(tests)} delta { {k: np.round(v, 3).tolist() for k, v in dtab.items()} }')
        for name, f in (('model', model), ('climatology', clim)):
            ll, br = score(tests, f)
            print(f'   {name:12s} log loss {ll:.3f}  bracket Brier {br:.4f}')
        by_lead = collections.defaultdict(list)
        for r in tests: by_lead[r['L']].append(r)
        for L in sorted(by_lead):
            ll, br = score(by_lead[L], model)
            print(f'     lead {BUCKETS[L]:>2}-{BUCKETS[L+1]:<2}h n={len(by_lead[L]):5d} log loss {ll:.3f} Brier {br:.4f}  params {np.round(prm[L], 3).tolist()}')
        params[kind] = {'delta': dtab, 'by_lead': [prm[L] for L in range(len(BUCKETS) - 1)], 'clim_sd_by_month': csd, 'clim_bias_by_month': cbias}
    os.makedirs(os.path.dirname(OUT), exist_ok=True)
    json.dump(params, open(OUT, 'w'), indent=1)
    print('wrote', OUT)


if __name__ == '__main__':
    main()
