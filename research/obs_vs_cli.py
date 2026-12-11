"""How does the CLI daily max/min relate to METAR data within the LST climate day?
Compares CLI high/low with (a) max/min of METAR T-group temps converted to F and rounded,
(b) max/min of 6-hour 1snTTT/2snTTT groups (tenths C) inside the day, (c) the 24-hour 4-group at
the first report after LST midnight."""
import collections, csv, datetime as dt, glob, json, math, os, re, sys
D = os.path.join(os.path.dirname(__file__), '..', 'data')
sys.path.insert(0, os.path.dirname(__file__))
TZOFF = {}
src = open(os.path.join(D, '..', 'src', 'config', 'stations.gen.ts')).read()
STD = {'America/New_York': -5, 'America/Chicago': -6, 'America/Denver': -7, 'America/Phoenix': -7, 'America/Los_Angeles': -8, 'America/Anchorage': -9, 'Pacific/Honolulu': -10, 'America/Detroit': -5, 'America/Indiana/Indianapolis': -5, 'America/Kentucky/Louisville': -5}
for icao, cli, city, tz in re.findall(r'\["([A-Z]{4})", "([A-Z0-9]{3})", "([^"]+)", "([^"]+)"\]', src): TZOFF[icao] = (cli, STD.get(tz, -5))

def f(c): return c * 9 / 5 + 32
def rnd(x): return math.floor(x + 0.5)
def sg(s, d): v = int(d) / 10; return -v if s == '1' else v

stats = collections.Counter(); ex = collections.defaultdict(list)
for icao, (cli, off) in sorted(TZOFF.items()):
    p = f'{D}/asos/{icao}.csv'; c = f'{D}/iem_cli/{icao}_2026.json'
    if not os.path.exists(p) or not os.path.exists(c): continue
    clis = {r['valid']: r for r in json.load(open(c))['results']}
    days = collections.defaultdict(lambda: {'t': [], 'x6': [], 'n6': [], 'x24': None, 'n24': None})
    for r in csv.DictReader(open(p)):
        t = dt.datetime.strptime(r['valid'], '%Y-%m-%d %H:%M') + dt.timedelta(hours=off)  # LST
        day = t.date().isoformat(); mt = r['metar']; rmk = mt.split(' RMK ')[1] if ' RMK ' in mt else ''
        m = re.search(r'\bT([01])(\d{3})([01])(\d{3})\b', rmk)
        if m: days[day]['t'].append(sg(m[1], m[2]))
        for g in re.finditer(r'(?:^|\s)1([01])(\d{3})(?=\s|$)', rmk): days[day]['x6'].append(sg(g[1], g[2]))
        for g in re.finditer(r'(?:^|\s)2([01])(\d{3})(?=\s|$)', rmk): days[day]['n6'].append(sg(g[1], g[2]))
        g4 = re.search(r'(?:^|\s)4([01])(\d{3})([01])(\d{3})(?=\s|$)', rmk)
        if g4 and ((t.hour == 23 and t.minute >= 45) or (t.hour == 0 and t.minute < 10)):
            dd_ = day if t.hour == 23 else (t - dt.timedelta(days=1)).date().isoformat()
            days[dd_]['x24'] = sg(g4[1], g4[2]); days[dd_]['n24'] = sg(g4[3], g4[4])
    for day, dd in days.items():
        cr = clis.get(day)
        if not cr or cr.get('high') in (None, 'M') or not dd['t']: continue
        hi, lo = cr['high'], cr['low']
        stats['days'] += 1
        a = rnd(f(max(dd['t'])))
        stats[f'tgroup_max_eq'] += a == hi; stats['tgroup_max_low_by1'] += a == hi - 1; stats['tgroup_max_low_by2+'] += a <= hi - 2; stats['tgroup_max_high'] += a > hi
        if dd['x6']:
            b = rnd(f(max(dd['x6'] + dd['t'])))
            stats['6h_max_eq'] += b == hi; stats['6h_max_off'] += b != hi
        if dd['x24'] is not None:
            stats['24h_n'] += 1
            c24 = rnd(f(dd['x24'])); stats['24h_max_eq'] += c24 == hi
            if c24 != hi and len(ex['24h']) < 5: ex['24h'].append((icao, day, hi, dd['x24'], c24))
            n24 = rnd(f(dd['n24'])); stats['24h_min_eq'] += n24 == lo
print(dict(stats))
for k, v in ex.items(): print(k, v)
