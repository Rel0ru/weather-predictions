"""Downloads archived (pre-cutoff) settled markets per series into data/historical/<series>.json."""
import json, os, sys
sys.path.insert(0, os.path.dirname(__file__))
from kalshi_client import get

out_dir = os.path.join(os.path.dirname(__file__), '..', 'data', 'historical')
os.makedirs(out_dir, exist_ok=True)
settled_dir = os.path.join(os.path.dirname(__file__), '..', 'data', 'settled')
# Series with recent activity: those that have live settled markets, plus explicit args.
series = sys.argv[1:] or sorted(f[:-5] for f in os.listdir(settled_dir) if f.endswith('.json') and json.load(open(os.path.join(settled_dir, f))))
for t in series:
    path = os.path.join(out_dir, f'{t}.json')
    if os.path.exists(path): continue
    markets, cursor = [], ''
    while True:
        r = get(f'/historical/markets?series_ticker={t}&limit=1000' + (f'&cursor={cursor}' if cursor else ''))
        markets += r.get('markets', [])
        cursor = r.get('cursor') or ''
        if not cursor or len(markets) >= 60000: break
    json.dump(markets, open(path, 'w'))
    print(t, len(markets), flush=True)
