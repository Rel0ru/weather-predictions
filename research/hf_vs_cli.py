"""5-minute HF METAR extremes (T-group, rounded F) vs CLI daily high/low."""
import csv, json, re, collections, datetime as dt, glob, math
STD = {'America/New_York': -5, 'America/Chicago': -6, 'America/Denver': -7, 'America/Phoenix': -7, 'America/Los_Angeles': -8}
src = open('src/config/stations.gen.ts').read()
TZ = {icao: STD.get(tz, -5) for icao, cli, city, tz in re.findall(r'\["([A-Z]{4})", "([A-Z0-9]{3})", "([^"]+)", "([^"]+)"\]', src)}
res = collections.Counter()
for f in glob.glob('data/asos_hf/*.csv'):
    icao = f.split('/')[-1][:-4]; off = TZ[icao]
    cli = {x['valid']: x for y in (2025, 2026) for x in json.load(open(f'data/iem_cli/{icao}_{y}.json'))['results']}
    mx = collections.defaultdict(lambda: -999); mn = collections.defaultdict(lambda: 999); n = collections.Counter()
    for r in csv.DictReader(open(f)):
        m = re.search(r'\bT([01])(\d{3})([01])(\d{3})\b', r['metar'])
        if not m: continue
        c = int(m[2]) / 10 * (-1 if m[1] == '1' else 1); F = c * 9 / 5 + 32
        d = (dt.datetime.strptime(r['valid'], '%Y-%m-%d %H:%M') + dt.timedelta(hours=off)).date().isoformat()
        mx[d] = max(mx[d], F); mn[d] = min(mn[d], F); n[d] += 1
    for d in mx:
        c = cli.get(d)
        if not c or n[d] < 250 or not isinstance(c['high'], int) or not isinstance(c['low'], int): continue
        res['n'] += 1; h = math.floor(mx[d] + 0.5); l = math.floor(mn[d] + 0.5)
        res['max_eq'] += h == c['high']; res['max_lo1'] += h == c['high'] - 1; res['max_hi'] += h > c['high']
        res['min_eq'] += l == c['low']; res['min_hi1'] += l == c['low'] + 1; res['min_lo'] += l < c['low']
print(dict(res))
