"""Per-minute Kalshi weather index history (non-detailed) for the given cities: data/index_plain/<city>/<date>.json"""
import datetime as dt, json, os, sys
sys.path.insert(0, os.path.dirname(__file__))
from kalshi_client import get
D = os.path.join(os.path.dirname(__file__), '..', 'data', 'index_plain')
start, end = dt.date.fromisoformat(sys.argv[1]), dt.date.fromisoformat(sys.argv[2])
for city in sys.argv[3].split(','):
    os.makedirs(f'{D}/{city}', exist_ok=True)
    d = end
    empty = 0
    while d >= start:
        p = f'{D}/{city}/{d}.json'
        if not os.path.exists(p):
            f = int(dt.datetime(d.year, d.month, d.day, tzinfo=dt.timezone.utc).timestamp() * 1000)
            r = get(f'/live_data/weather/{city}?from={f}&to={f + 86400000 - 1}')
            json.dump(r.get('timeseries', []), open(p, 'w'))
            empty = empty + 1 if not r.get('timeseries') else 0
            if empty >= 5: break
        d -= dt.timedelta(days=1)
    print(city, 'done', flush=True)
