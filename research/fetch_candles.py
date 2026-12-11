"""Hourly candlesticks (yes bid/ask close per hour) for every settled event of the given series families,
from the live data set (events after the historical cutoff). Output: data/candles/<event>.json"""
import collections, datetime as dt, glob, json, os, re, sys, time
sys.path.insert(0, os.path.dirname(__file__))
from kalshi_client import get
D = os.path.join(os.path.dirname(__file__), '..', 'data')
os.makedirs(f'{D}/candles', exist_ok=True)
pat = re.compile(sys.argv[1] if len(sys.argv) > 1 else r'^KX(HIGH|LOWT)')
for f in sorted(glob.glob(f'{D}/settled/*.json')):
    s = os.path.basename(f)[:-5]
    if not pat.search(s): continue
    ev = collections.defaultdict(list)
    for m in json.load(open(f)): ev[m['event_ticker']].append(m)
    for e, ms in sorted(ev.items()):
        p = f'{D}/candles/{e}.json'
        if os.path.exists(p): continue
        op = min(dt.datetime.fromisoformat(m['open_time'].replace('Z', '+00:00')) for m in ms)
        cl = max(dt.datetime.fromisoformat(m['close_time'].replace('Z', '+00:00')) for m in ms)
        try:
            r = get(f'/series/{s}/events/{e}/candlesticks?start_ts={int(op.timestamp())}&end_ts={int(cl.timestamp()) + 3600}&period_interval=60')
        except Exception as ex:
            print('err', e, ex, flush=True); continue
        json.dump(r, open(p, 'w'))
    print(s, len(ev), flush=True)
