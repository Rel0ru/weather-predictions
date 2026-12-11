"""Hourly index nowcast: V(H) = I(t) + a + b*trend30*(L/30) + c*clim + eps, eps ~ N(0, sigma_L).
I(t) is the latest index value 2 minutes before the decision (publication lag), trend30 its 30-minute change,
clim the mean change over the same clock interval in the previous 14 days. Fits per lead bucket on data
before SPLIT, scores after SPLIT against persistence, writes src/model/params/hourly_index.json."""
import collections, glob, json, math, os, sys
import numpy as np
from scipy.optimize import minimize
from scipy.stats import norm

D = os.path.join(os.path.dirname(__file__), '..', 'data', 'index_plain')
OUT = os.path.join(os.path.dirname(__file__), '..', 'src', 'model', 'params', 'hourly_index.json')
LEADS = [5, 10, 15, 20, 30, 45, 60, 90, 120]
SPLIT = sys.argv[1] if len(sys.argv) > 1 else '2026-12-01'
H = 3600_000; M = 60_000


def load(city):
    pts = {}
    for f in glob.glob(f'{D}/{city}/*.json'):
        for p in json.load(open(f)):
            if p.get('v') is not None: pts[p['t']] = p['v']
    return pts


def latest(pts, t, maxback=20):
    for k in range(maxback):
        v = pts.get(t - k * M)
        if v is not None: return v
    return None


def rows_for(city):
    pts = load(city)
    if not pts: return []
    hours = sorted(t for t in pts if t % H == 0)
    out = []
    for Ht in hours:
        y = pts[Ht]
        for L in LEADS:
            t = Ht - L * M
            it = latest(pts, t - 2 * M)
            it30 = latest(pts, t - 32 * M)
            if it is None or it30 is None: continue
            ch = []
            for d in range(1, 15):
                a, b = pts.get(Ht - d * 86400_000), latest(pts, t - 2 * M - d * 86400_000)
                if a is not None and b is not None: ch.append(a - b)
            clim = float(np.mean(ch)) if len(ch) >= 5 else 0.0
            day = __import__('datetime').datetime.utcfromtimestamp(Ht / 1000).date().isoformat()
            out.append(dict(city=city, H=Ht, day=day, L=L, it=it, trend=it - it30, clim=clim, y=y, hour=(Ht // H) % 24))
    return out


def fit(rs):
    y = np.array([r['y'] for r in rs]); it = np.array([r['it'] for r in rs])
    tr = np.array([r['trend'] * r['L'] / 30 for r in rs]); cl = np.array([r['clim'] for r in rs])
    def nll(x):
        a, b, c, ls = x
        mu = it + a + b * tr + c * cl
        return -np.mean(norm.logpdf(y, mu, math.exp(ls)))
    res = minimize(nll, [0, 0.3, 0.5, 0], method='L-BFGS-B', bounds=[(-2, 2), (-0.5, 1.5), (-0.5, 1.5), (-4, 2)])
    a, b, c, ls = res.x
    return [float(a), float(b), float(c), float(math.exp(ls))]


def crps_brier(rs, prm):
    """Brier over strikes at whole-degree X.99 around the truth, and log density."""
    br = n = ll = 0.0
    for r in rs:
        a, b, c, s = prm
        mu = r['it'] + a + b * r['trend'] * r['L'] / 30 + c * r['clim']
        base = math.floor(r['y'])
        for k in range(-3, 4):
            th = base + k - 0.01
            p = 1 - norm.cdf(th + 0.005, mu, s)
            br += (p - (r['y'] > th)) ** 2; n += 1
        ll -= norm.logpdf(r['y'], mu, s)
    return br / n, ll / len(rs)


def main():
    rs = []
    for city in ('nyc', 'chicago', 'la-coastal', 'miami'): rs += rows_for(city)
    train = [r for r in rs if r['day'] < SPLIT]; test = [r for r in rs if r['day'] >= SPLIT]
    params = {'leads': LEADS, 'split': SPLIT, 'by_lead': {}, 'clim': {}}
    print(f'rows train {len(train)} test {len(test)}')
    for L in LEADS:
        tr = [r for r in train if r['L'] == L]; te = [r for r in test if r['L'] == L]
        prm = fit(tr)
        pers = [0.0, 0.0, 0.0, float(np.std([r['y'] - r['it'] for r in tr]))]
        b1, l1 = crps_brier(te, prm); b0, l0 = crps_brier(te, pers)
        print(f'lead {L:3d}m n={len(te):5d}  model Brier {b1:.4f} logdens {l1:.3f} | persistence Brier {b0:.4f} logdens {l0:.3f}  params {np.round(prm, 3).tolist()}')
        params['by_lead'][str(L)] = prm
    # recent clim table (last 21 days): mean change to the top of hour by city, UTC hour, lead
    for city in ('nyc', 'chicago', 'la-coastal', 'miami'):
        recent = [r for r in rs if r['city'] == city]
        last_day = max(r['day'] for r in recent)
        tab = collections.defaultdict(list)
        for r in recent:
            if r['day'] >= str(__import__('datetime').date.fromisoformat(last_day) - __import__('datetime').timedelta(days=21)):
                tab[f"{r['hour']}:{r['L']}"].append(r['y'] - r['it'])
        params['clim'][city] = {k: round(float(np.mean(v)), 3) for k, v in tab.items() if len(v) >= 5}
    os.makedirs(os.path.dirname(OUT), exist_ok=True)
    json.dump(params, open(OUT, 'w'), indent=1)
    print('wrote', OUT)


if __name__ == '__main__':
    main()
