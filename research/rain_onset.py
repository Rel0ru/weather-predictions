"""Does the KXRAIN market lag the first METAR report of measurable rain at the CLI station?
For a sample of YES-settled markets: onset = first hourly METAR in the climate day with a P group >= 0.01
(availability = report time + 2 min). Looks at the 1-minute YES ask from onset to +60 min."""
import collections, csv, datetime as dt, json, os, random, re, sys
sys.path.insert(0, os.path.dirname(__file__))
from kalshi_client import get
from verify_settlement import event_date
D = os.path.join(os.path.dirname(__file__), '..', 'data')
os.makedirs(f'{D}/candles_onset', exist_ok=True)
STD = {'America/New_York': -5, 'America/Chicago': -6, 'America/Denver': -7, 'America/Phoenix': -7, 'America/Los_Angeles': -8}
src = open(os.path.join(D, '..', 'src', 'config', 'stations.gen.ts')).read()
CLI2 = {cli: (icao, STD.get(tz, -5)) for icao, cli, city, tz in re.findall(r'\["([A-Z]{4})", "([A-Z0-9]{3})", "([^"]+)", "([^"]+)"\]', src)}
N = int(sys.argv[1]) if len(sys.argv) > 1 else 200
UTC = dt.timezone.utc

def onset(icao, day, off):
    start = dt.datetime(day.year, day.month, day.day, tzinfo=UTC) - dt.timedelta(hours=off)
    end = start + dt.timedelta(days=1)
    for r in csv.DictReader(open(f'{D}/asos/{icao}.csv')):
        ts = dt.datetime.strptime(r['valid'], '%Y-%m-%d %H:%M').replace(tzinfo=UTC)
        if ts <= start or ts >= end: continue
        m = re.search(r'\sP(\d{4})(?=\s|$)', r['metar'].split(' RMK ')[1] if ' RMK ' in r['metar'] else '')
        if m and int(m[1]) >= 1: return ts + dt.timedelta(minutes=2)
    return None

random.seed(11)
ms = [m for m in json.load(open(f'{D}/settled/KXRAIN.json')) if m.get('result') == 'yes']
rows = []
for m in random.sample(ms, min(N, len(ms))):
    cli = re.search(r'CLI([A-Z0-9]{3})', m['rules_primary'])[1]
    icao, off = CLI2[cli]
    day = dt.date.fromisoformat(event_date(m['event_ticker']))
    t0 = onset(icao, day, off)
    if not t0: rows.append((m['ticker'], None, 'no METAR onset')); continue
    p = f'{D}/candles_onset/{m["ticker"]}.json'
    if not os.path.exists(p):
        try: j = get(f'/series/KXRAIN/markets/{m["ticker"]}/candlesticks?start_ts={int(t0.timestamp()) - 600}&end_ts={int(t0.timestamp()) + 3600}&period_interval=1')
        except Exception as e: rows.append((m['ticker'], None, f'err {e}')); continue
        json.dump(j, open(p, 'w'))
    j = json.load(open(p))
    cs = sorted(j.get('candlesticks', []), key=lambda c: c['end_period_ts'])
    after = [c for c in cs if c['end_period_ts'] >= t0.timestamp()]
    asks = [float(c['yes_ask']['close_dollars']) for c in after if c.get('yes_ask', {}).get('close_dollars') is not None]
    vol = sum(float(c.get('volume_fp') or 0) for c in after)
    rows.append((m['ticker'], t0.isoformat(), asks[:1], min(asks) if asks else None, asks[10] if len(asks) > 10 else None, asks[30] if len(asks) > 30 else None, vol))
ok = [r for r in rows if r[1] and r[2]]
first = [r[2][0] for r in ok]
print('markets', len(rows), 'with onset and quotes', len(ok))
for th in (0.99, 0.97, 0.95, 0.9, 0.8):
    print(f'  YES ask at onset < {th}: {sum(a < th for a in first)} of {len(first)}')
print('  mean ask at onset', sum(first) / max(1, len(first)), ' at +10m', sum(r[4] for r in ok if r[4]) / max(1, sum(1 for r in ok if r[4])), ' at +30m', sum(r[5] for r in ok if r[5]) / max(1, sum(1 for r in ok if r[5])))
print('  examples', ok[:8])
