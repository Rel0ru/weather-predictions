"""Hourly index nowcast vs Kalshi prices on settled KXTEMP*HS events (Dec 1+, out of sample).
Fetches 1-minute event candlesticks for a sample of events, then at leads 5..55 min compares model P(YES)
with the market mid (last 1-min candle closed before the decision), and simulates taker trades."""
import collections, datetime as dt, json, math, os, random, re, sys
import numpy as np
from scipy.stats import norm
sys.path.insert(0, os.path.dirname(__file__))
from kalshi_client import get
import fit_hourly as fh

D = os.path.join(os.path.dirname(__file__), '..', 'data')
os.makedirs(f'{D}/candles_1m', exist_ok=True)
SER = {'KXTEMPNYCHS': 'nyc', 'KXTEMPCHIHS': 'chicago', 'KXTEMPLAXHS': 'la-coastal', 'KXTEMPMIAH': 'miami'}
MON = {m: i + 1 for i, m in enumerate('JAN FEB MAR APR MAY JUN JUL AUG SEP OCT NOV DEC'.split())}
params = json.load(open(fh.OUT))
N = int(sys.argv[1]) if len(sys.argv) > 1 else 120
MIN_EDGE = 0.03

def fee(p): return math.ceil(0.07 * 10 * p * (1 - p) * 100 - 1e-9) / 1000

random.seed(3)
rows = []
for s, city in SER.items():
    pts = fh.load(city)
    ms = json.load(open(f'{D}/settled_extra/{s}.json'))
    ev = collections.defaultdict(list)
    for m in ms: ev[m['event_ticker']].append(m)
    evs = [e for e in ev if e.split('-')[1] >= '26DEC01']
    for e in random.sample(evs, min(N, len(evs))):
        mm = re.fullmatch(r'(\d{2})([A-Z]{3})(\d{2})(\d{2})', e.split('-')[1])
        H = int((dt.datetime(2000 + int(mm[1]), MON[mm[2]], int(mm[3]), int(mm[4]), tzinfo=dt.timezone.utc) + dt.timedelta(hours=5)).timestamp() * 1000)
        p = f'{D}/candles_1m/{e}.json'
        if not os.path.exists(p):
            try: j = get(f'/series/{s}/events/{e}/candlesticks?start_ts={H // 1000 - 4200}&end_ts={H // 1000}&period_interval=1')
            except Exception as ex: print('err', e, ex); continue
            json.dump(j, open(p, 'w'))
        j = json.load(open(p))
        cs = {t: {c['end_period_ts'] * 1000: c for c in cl} for t, cl in zip(j.get('market_tickers', []), j.get('market_candlesticks', []))}
        for L in (5, 10, 15, 20, 30, 45, 55):
            t = H - L * 60000
            it = fh.latest(pts, t - 2 * 60000); it30 = fh.latest(pts, t - 32 * 60000)
            if it is None or it30 is None: continue
            key = str(min(params['leads'], key=lambda l: abs(l - L)))
            a, b, c, sig = params['by_lead'][key]
            clim = params['clim'].get(city, {}).get(f"{(H // 3600000) % 24}:{key}", 0)
            mu = it + a + b * (it - it30) * L / 30 + c * clim
            for m in ev[e]:
                if m.get('result') not in ('yes', 'no'): continue
                pm = 1 - norm.cdf(m['floor_strike'] + 0.005, mu, sig) if m['strike_type'] == 'greater' else None
                if pm is None: continue
                cand = cs.get(m['ticker'], {}).get((t // 60000) * 60000)
                bid = ask = None
                if cand:
                    bid = cand['yes_bid'].get('close_dollars'); ask = cand['yes_ask'].get('close_dollars')
                    bid = float(bid) if bid is not None else None; ask = float(ask) if ask is not None else None
                rows.append((city, L, pm, bid, ask, 1 if m['result'] == 'yes' else 0, m['ticker']))
print('rows', len(rows))
q = [r for r in rows if r[3] is not None and r[4] is not None and 0 < r[3] < r[4] < 1 and r[4] - r[3] <= 0.2]
pm = np.array([r[2] for r in q]); mk = np.array([(r[3] + r[4]) / 2 for r in q]); y = np.array([r[5] for r in q])
print(f'quoted {len(q)}: model Brier {np.mean((pm - y) ** 2):.4f}  market mid Brier {np.mean((mk - y) ** 2):.4f}')
for L in (5, 10, 15, 20, 30, 45, 55):
    k = np.array([r[1] == L for r in q])
    if k.any(): print(f'  lead {L:2d}m n={k.sum():4d} model {np.mean((pm[k]-y[k])**2):.4f} market {np.mean((mk[k]-y[k])**2):.4f}')
pnl = []; held = set()
for r in sorted(q, key=lambda r: -r[1]):
    city, L, p, bid, ask, yy, tk = r
    if tk in held: continue
    for side, price, ev_ in (('yes', ask, p - ask), ('no', 1 - bid, bid - p)):
        if 0.02 < price < 0.98 and ev_ - fee(price) >= MIN_EDGE:
            win = (side == 'yes') == (yy == 1)
            pnl.append((1 - price if win else -price) - fee(price)); held.add(tk); break
pnl = np.array(pnl)
print(f'simulated trades {len(pnl)}  P&L ${pnl.sum():.2f}  mean {pnl.mean() if len(pnl) else 0:.3f}  win rate {np.mean(pnl > 0) if len(pnl) else 0:.2f}')
