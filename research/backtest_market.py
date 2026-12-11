"""Out-of-sample comparison of the daily high/low model with Kalshi's own prices, and simulated P&L.

For each decision row on or after SPLIT whose event has hourly candlesticks: model P(YES) for every strike
(from the same fitted distribution) vs the market mid at the last hourly candle closed before the decision.
Simulated trading: buy the side the model favours when its edge after the taker fee is >= MIN_EDGE, at the
worse of the ask at the candle before and after the decision (conservative fill), 1 position per market.
Writes the summary into src/model/params/backtest_summary.json (shown on the Performance page)."""
import collections, glob, json, math, os, sys
import numpy as np
sys.path.insert(0, os.path.dirname(__file__))
import fit_temp as ft

D = os.path.join(os.path.dirname(__file__), '..', 'data')
SUMMARY = os.path.join(os.path.dirname(__file__), '..', 'src', 'model', 'params', 'backtest_summary.json')
SPLIT = '2026-10-01'
MIN_EDGE = float(sys.argv[1]) if len(sys.argv) > 1 else 0.04
SERIES = json.load(open(f'{D}/cli_series_map.json'))


def fee(price, count=10):
    return math.ceil(0.07 * count * price * (1 - price) * 100 - 1e-9) / 100 / count


def implied(m, v):
    st, fl, cp = m['strike_type'], m.get('floor_strike'), m.get('cap_strike')
    if st == 'greater': return v > fl
    if st == 'less': return v < cp
    if st == 'between': return fl <= v <= cp
    if st == 'greater_or_equal': return v >= fl
    if st == 'less_or_equal': return v <= cp
    return None


def main():
    params = json.load(open(ft.OUT))
    from verify_settlement import event_date
    markets = collections.defaultdict(dict)  # (cli, kind, date) -> {ticker: market}
    ev_of = {}
    for cli, series in SERIES.items():
        for s in series:
            kind = 'high' if s.startswith('KXHIGH') else 'low'
            for sub in ('settled', 'historical'):
                p = f'{D}/{sub}/{s}.json'
                if not os.path.exists(p): continue
                for m in json.load(open(p)):
                    if m.get('result') not in ('yes', 'no'): continue
                    d = event_date(m['event_ticker'])
                    markets[(cli, kind, d)][m['ticker']] = m
                    ev_of[m['ticker']] = m['event_ticker']
    candles = {}
    def get_candles(event):
        if event in candles: return candles[event]
        p = f'{D}/candles/{event}.json'
        out = {}
        if os.path.exists(p):
            j = json.load(open(p))
            for t, cs in zip(j.get('market_tickers', []), j.get('market_candlesticks', [])):
                out[t] = {c['end_period_ts'] * 1000: c for c in cs}
        candles[event] = out
        return out
    def quote(cs, ts):
        c = cs.get(ts)
        if not c: return None, None
        b = c.get('yes_bid', {}).get('close_dollars'); a = c.get('yes_ask', {}).get('close_dollars')
        b = float(b) if b is not None else None; a = float(a) if a is not None else None
        return b, a
    stats = {}
    for kind in ('high', 'low'):
        s = 1 if kind == 'high' else -1
        rs = [r for r in ft.rows(kind) if r['date'] >= SPLIT]
        dt_ = params[kind]['delta']
        pm, pk, ym = [], [], []  # model p, market mid, outcome (where market two-sided)
        leads_q = []
        all_m = []
        trades = []
        held = set()
        for r in sorted(rs, key=lambda r: r['t']):
            key = (r['station'], kind, r['date'])
            ms = markets.get(key)
            if not ms: continue
            ev = ev_of[next(iter(ms))]
            cs = get_candles(ev)
            if not cs: continue
            prev_ts = (r['t'] // 3600_000) * 3600_000
            next_ts = prev_ts + 3600_000
            L = ft.bucket(r['h_to_end'])
            ks = np.arange(r['y'] - 60, r['y'] + 61)
            P = ft.pmf(r, params[kind]['by_lead'][L], dt_, ks); P = P / P.sum()
            vals = s * ks  # actual temperatures
            for t, m in ms.items():
                yes = 1 if m['result'] == 'yes' else 0
                p = float(sum(P[i] for i, v in enumerate(vals) if implied(m, v)))
                all_m.append((p, yes))
                b, a = quote(cs.get(t, {}), prev_ts)
                if b is None or a is None or not (0 < b < a < 1) or a - b > 0.2: continue
                pm.append(p); pk.append((a + b) / 2); ym.append(yes); leads_q.append(r['h_to_end'])
                if t in held or r['h_to_end'] < 0.2: continue
                b2, a2 = quote(cs.get(t, {}), next_ts)
                ask = max(a, a2) if a2 is not None else a
                bid = min(b, b2) if b2 is not None else b
                for side, price, evv in (('yes', ask, p - ask), ('no', 1 - bid, bid - p)):
                    if not (0.02 < price < 0.98): continue
                    edge = evv - fee(price)
                    if edge >= MIN_EDGE:
                        win = (side == 'yes') == (yes == 1)
                        pnl = (1 - price if win else -price) - fee(price)
                        trades.append((r['t'], t, side, price, p, edge, pnl, r['h_to_end']))
                        held.add(t)
                        break
        pm, pk, ym = np.array(pm), np.array(pk), np.array(ym)
        if len(pm):
            print(kind, 'calibration on quoted strikes (bin: model avg/outcome | market avg/outcome):')
            for lo in np.arange(0, 1, 0.1):
                mm = (pm >= lo) & (pm < lo + 0.1); mk = (pk >= lo) & (pk < lo + 0.1)
                print(f'  {lo:.1f}  model {pm[mm].mean() if mm.any() else 0:.2f}/{ym[mm].mean() if mm.any() else 0:.2f} n={mm.sum():5d} | market {pk[mk].mean() if mk.any() else 0:.2f}/{ym[mk].mean() if mk.any() else 0:.2f} n={mk.sum():5d}')
            lead = np.array(leads_q)
            for lo, hi in ((0, 6), (6, 12), (12, 18), (18, 24), (24, 36), (36, 60)):
                k = (lead >= lo) & (lead < hi)
                if k.any(): print(f'  lead {lo}-{hi}h n={k.sum()} model Brier {np.mean((pm[k]-ym[k])**2):.4f} market {np.mean((pk[k]-ym[k])**2):.4f}')
            # simple pool: logit average
            lg = lambda x: np.log(np.clip(x, 1e-3, 1 - 1e-3) / (1 - np.clip(x, 1e-3, 1 - 1e-3)))
            for w in (0.0, 0.2, 0.35, 0.5):
                pool = 1 / (1 + np.exp(-((1 - w) * lg(pk) + w * lg(pm))))
                print(f'  logit pool w_model={w}: Brier {np.mean((pool-ym)**2):.4f}')
        def brier(x, y): return float(np.mean((x - y) ** 2))
        def ll(x, y): x = np.clip(x, 1e-4, 1 - 1e-4); return float(-np.mean(y * np.log(x) + (1 - y) * np.log(1 - x)))
        am = np.array(all_m) if all_m else np.zeros((0, 2))
        if not len(am): continue
        pnl = np.array([t[6] for t in trades]) if trades else np.zeros(0)
        cost = np.array([t[3] for t in trades]) if trades else np.zeros(0)
        by_lead = collections.defaultdict(list)
        for t in trades: by_lead[int(t[7] // 6) * 6].append(t[6])
        def rel(p, y):
            out = []
            for lo in np.arange(0, 1, 0.1):
                k = (p >= lo) & (p < lo + 0.1 + (1e-9 if lo >= 0.9 else 0))
                if k.any(): out.append([round(float(lo), 1), round(float(p[k].mean()), 3), round(float(y[k].mean()), 3), int(k.sum())])
            return out
        stats_rel = {'model_all': rel(am[:, 0], am[:, 1]), 'model_quoted': rel(pm, ym), 'market_quoted': rel(pk, ym)}
        stats[kind] = {
            'reliability': stats_rel,
            'n_all': len(am), 'model_all': (brier(am[:, 0], am[:, 1]), ll(am[:, 0], am[:, 1])),
            'n_quoted': len(pm), 'model_quoted': (brier(pm, ym), ll(pm, ym)), 'market_quoted': (brier(pk, ym), ll(pk, ym)),
            'trades': len(trades), 'pnl': float(pnl.sum()), 'staked': float(cost.sum()),
            'win_rate': float(np.mean(pnl > 0)) if len(pnl) else None,
            'pnl_by_lead_h': {k: (len(v), round(float(np.sum(v)), 2)) for k, v in sorted(by_lead.items())},
        }
        print(kind, json.dumps(stats[kind], indent=1))
    fam = {}
    for kind, st in stats.items():
        fam[f'daily {kind} (Oct 1 – Dec 10, 2026)'] = {
            'note': f'Decision points every NBM cycle (4 per day). Market = mid of the last hourly candle before the decision, spread <= 20 cents. Simulated taker fills at the worse adjacent hourly ask, min edge {MIN_EDGE:.2f} after fees, one position per market, 1 contract each.',
            'rows': [
                {'name': 'Model, all strikes', 'n': st['n_all'], 'brier': st['model_all'][0], 'logloss': st['model_all'][1]},
                {'name': 'Model, where quoted', 'n': st['n_quoted'], 'brier': st['model_quoted'][0], 'logloss': st['model_quoted'][1]},
                {'name': 'Market mid, same moments', 'n': st['n_quoted'], 'brier': st['market_quoted'][0], 'logloss': st['market_quoted'][1]},
            ],
            'reliability': st['reliability'],
            'pnl': f"Simulated: {st['trades']} trades, P&L ${st['pnl']:.2f} per 1-contract positions (staked ${st['staked']:.2f}), win rate {st['win_rate'] if st['win_rate'] is None else round(st['win_rate'] * 100)}%. By hours to day end: {st['pnl_by_lead_h']}",
        }
    summ = json.load(open(SUMMARY)) if os.path.exists(SUMMARY) else {}
    summ.setdefault('families', {}).update(fam)
    summ['generated'] = __import__('datetime').datetime.utcnow().isoformat() + 'Z'
    json.dump(summ, open(SUMMARY, 'w'), indent=1)


if __name__ == '__main__':
    main()
