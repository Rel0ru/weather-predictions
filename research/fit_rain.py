"""Daily rain model (P(CLI precip >= 0.01)) and out-of-sample comparison with KXRAIN market prices.

  observed >= 0.01 so far  -> P = q_obs (empirical)
  otherwise                -> logit P = a_L + b_L * z_comb + c_L * z_max
     z_comb = logit(1 - prod(1 - P01_h) * prod(1 - P06_k)) over the remaining window (independence product)
     z_max  = logit(max single-period PoP)
per lead bucket L. Writes src/model/params/rain_daily.json and appends to backtest_summary.json."""
import collections, glob, json, math, os, re, sys
import numpy as np
from sklearn.linear_model import LogisticRegression

D = os.path.join(os.path.dirname(__file__), '..', 'data')
OUT = os.path.join(os.path.dirname(__file__), '..', 'src', 'model', 'params', 'rain_daily.json')
SUMMARY = os.path.join(os.path.dirname(__file__), '..', 'src', 'model', 'params', 'backtest_summary.json')
BUCKETS = [0, 3, 6, 12, 18, 24, 36, 60]
SPLIT = '2026-10-01'
MIN_EDGE = 0.04


def bucket(h):
    for i in range(len(BUCKETS) - 1):
        if BUCKETS[i] <= h < BUCKETS[i + 1]: return i
    return len(BUCKETS) - 2


def lg(p): p = min(max(p, 0.005), 0.995); return math.log(p / (1 - p))


def feats(r):
    q = 1.0
    for p in r['p01']: q *= 1 - p / 100
    for p in r['p06']: q *= 1 - p / 100
    mx = max([p / 100 for p in r['p01'] + r['p06']] or [0.0])
    return [lg(1 - q), lg(mx)]


def fee(price): return math.ceil(0.07 * 10 * price * (1 - price) * 100 - 1e-9) / 1000


def main():
    rs = [json.loads(l) for l in open(f'{D}/features_rain.jsonl')]
    train = [r for r in rs if r['date'] < SPLIT]; test = [r for r in rs if r['date'] >= SPLIT]
    obs_tr = [r for r in train if r['so_far'] >= 0.01]
    q_obs = (sum(r['y'] for r in obs_tr) + 1) / (len(obs_tr) + 2)
    models = {}
    for L in range(len(BUCKETS) - 1):
        tr = [r for r in train if r['so_far'] < 0.01 and bucket(r['h_to_end']) == L]
        X = np.array([feats(r) for r in tr]); y = np.array([r['y'] for r in tr])
        m = LogisticRegression(C=1.0).fit(X, y)
        models[L] = [float(m.intercept_[0]), float(m.coef_[0][0]), float(m.coef_[0][1])]
    # climatology by station-month from train
    cl = collections.defaultdict(lambda: [1, 2])
    days = {}
    for r in train: days[(r['station'], r['date'])] = (r['month'], r['y'])
    for (s, d), (mo, y) in days.items(): cl[(s, mo)][0] += y; cl[(s, mo)][1] += 1

    def predict(r):
        if r['so_far'] >= 0.01: return q_obs
        a, b, c = models[bucket(r['h_to_end'])]
        z = a + b * feats(r)[0] + c * feats(r)[1]
        return 1 / (1 + math.exp(-z))

    def raw_nbm(r):
        q = 1.0
        for p in r['p01'] + r['p06']: q *= 1 - p / 100
        return 1 - q if r['p01'] or r['p06'] else 0.0

    def score(xs):
        p = np.array([x[0] for x in xs]); y = np.array([x[1] for x in xs])
        pc = np.clip(p, 1e-4, 1 - 1e-4)
        return float(np.mean((p - y) ** 2)), float(-np.mean(y * np.log(pc) + (1 - y) * np.log(1 - pc)))

    res = {
        'model': score([(predict(r), r['y']) for r in test]),
        'NBM PoP as is': score([(raw_nbm(r) if r['so_far'] < 0.01 else 1.0, r['y']) for r in test]),
        'climatology': score([(cl[(r['station'], r['month'])][0] / cl[(r['station'], r['month'])][1], r['y']) for r in test]),
    }
    print('test rows', len(test), json.dumps(res, indent=1))
    def rel(xs):
        p = np.array([x[0] for x in xs]); y = np.array([x[1] for x in xs]); out = []
        for lo in np.arange(0, 1, 0.1):
            k = (p >= lo) & (p < lo + 0.1 + (1e-9 if lo >= 0.9 else 0))
            if k.any(): out.append([round(float(lo), 1), round(float(p[k].mean()), 3), round(float(y[k].mean()), 3), int(k.sum())])
        return out
    reliability = {'model_all': rel([(predict(r), r['y']) for r in test])}

    # market comparison
    from verify_settlement import event_date
    mk = collections.defaultdict(dict)
    for m in json.load(open(f'{D}/settled/KXRAIN.json')):
        if m.get('result') not in ('yes', 'no'): continue
        st = re.search(r'CLI([A-Z0-9]{3})', m['rules_primary'])[1]
        mk[(st, event_date(m['event_ticker']))] = m
    cands = {}
    def candles(ev):
        if ev not in cands:
            p = f'{D}/candles/{ev}.json'; out = {}
            if os.path.exists(p):
                j = json.load(open(p))
                for t, cs in zip(j.get('market_tickers', []), j.get('market_candlesticks', [])): out[t] = {c['end_period_ts'] * 1000: c for c in cs}
            cands[ev] = out
        return cands[ev]
    def q(c):
        if not c: return None, None
        b, a = c['yes_bid'].get('close_dollars'), c['yes_ask'].get('close_dollars')
        return (float(b) if b is not None else None), (float(a) if a is not None else None)
    pm, pk, ys, trades, held = [], [], [], [], set()
    for r in sorted(test, key=lambda r: r['t']):
        m = mk.get((r['station'], r['date']))
        if not m: continue
        cs = candles(m['event_ticker']).get(m['ticker'], {})
        prev = (r['t'] // 3600_000) * 3600_000
        b, a = q(cs.get(prev))
        if b is None or a is None or not (0 < b < a < 1) or a - b > 0.2: continue
        p = predict(r); y = 1 if m['result'] == 'yes' else 0
        pm.append(p); pk.append((a + b) / 2); ys.append(y)
        if m['ticker'] in held: continue
        b2, a2 = q(cs.get(prev + 3600_000))
        ask = max(a, a2) if a2 is not None else a; bid = min(b, b2) if b2 is not None else b
        for side, price, ev_ in (('yes', ask, p - ask), ('no', 1 - bid, bid - p)):
            if 0.02 < price < 0.98 and ev_ - fee(price) >= MIN_EDGE:
                win = (side == 'yes') == (y == 1)
                trades.append((1 - price if win else -price) - fee(price)); held.add(m['ticker']); break
    reliability['model_quoted'] = rel(list(zip(pm, ys))); reliability['market_quoted'] = rel(list(zip(pk, ys)))
    pm, pk, ys = np.array(pm), np.array(pk), np.array(ys)
    tr = np.array(trades)
    mres = {'n': len(pm), 'model': (float(np.mean((pm - ys) ** 2)),), 'market': (float(np.mean((pk - ys) ** 2)),),
            'trades': len(tr), 'pnl': float(tr.sum()) if len(tr) else 0.0, 'win_rate': float(np.mean(tr > 0)) if len(tr) else None}
    print('market comparison', json.dumps(mres))
    json.dump({'buckets': BUCKETS, 'split': SPLIT, 'q_obs': q_obs, 'by_lead': [models[L] for L in range(len(BUCKETS) - 1)]}, open(OUT, 'w'), indent=1)
    summ = json.load(open(SUMMARY)) if os.path.exists(SUMMARY) else {'families': {}}
    summ.setdefault('families', {})['daily rain, KXRAIN (Oct 1 – Dec 10, 2026)'] = {
        'note': f'P(CLI precip >= 0.01"). Decision points every NBM cycle. Market = mid of the last hourly candle before the decision (spread <= 20 cents). Simulated taker fills at the worse adjacent hourly quote, min edge {MIN_EDGE:.2f} after fees.',
        'rows': [{'name': 'Model, all stations', 'n': len(test), 'brier': res['model'][0], 'logloss': res['model'][1]},
                 {'name': 'NBM PoP as published', 'n': len(test), 'brier': res['NBM PoP as is'][0], 'logloss': res['NBM PoP as is'][1]},
                 {'name': 'Climatology', 'n': len(test), 'brier': res['climatology'][0], 'logloss': res['climatology'][1]},
                 {'name': 'Model, where quoted', 'n': mres['n'], 'brier': mres['model'][0]},
                 {'name': 'Market mid, same moments', 'n': mres['n'], 'brier': mres['market'][0]}],
        'reliability': reliability,
        'pnl': f"Simulated: {mres['trades']} trades, P&L ${mres['pnl']:.2f} on 1-contract positions, win rate {None if mres['win_rate'] is None else round(mres['win_rate'] * 100)}%.",
    }
    json.dump(summ, open(SUMMARY, 'w'), indent=1)


if __name__ == '__main__':
    main()
