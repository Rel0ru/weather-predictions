"""Downloads settled markets for every tracked weather series into data/settled/<series>.json."""
import json, os, re, sys, time
sys.path.insert(0, os.path.dirname(__file__))
from kalshi_client import get

TRACK = re.compile(r'^KX(HIGH|LOW|TEMP|RAIN|SNOW|WIND|AVGT|WEEKHT|HEATA|HDD|CDD|PRECIP|FIRSTSNOW|MONTHLOW|MSNLOWT|SJCLOWT|DENHIGH|HOUHIGH|PHILHIGH|MINNYC|RFQ)|^KX[A-Z]{3,5}SNOWM$')
out_dir = os.path.join(os.path.dirname(__file__), '..', 'data', 'settled')
os.makedirs(out_dir, exist_ok=True)
series = get('/series?category=Climate%20and%20Weather')['series']
tickers = sorted(s['ticker'] for s in series if TRACK.search(s['ticker']))
tickers += [t for t in ('KXRFQRAIN', 'KXRFQRAINHOURS') if t not in tickers]
only = sys.argv[1:]
for t in tickers:
    if only and t not in only: continue
    path = os.path.join(out_dir, f'{t}.json')
    if os.path.exists(path) and not only: continue
    markets, cursor = [], ''
    while True:
        r = get(f'/markets?series_ticker={t}&status=settled&limit=1000' + (f'&cursor={cursor}' if cursor else ''))
        markets += r.get('markets', [])
        cursor = r.get('cursor') or ''
        if not cursor or len(markets) >= 20000: break
    json.dump(markets, open(path, 'w'))
    print(t, len(markets), flush=True)
