"""Fetches comparison data for settlement verification into data/:
- TWC climate portal daily tables (primary + international) per date
- IEM archive of NWS CLI values per station-year
"""
import datetime as dt, json, os, sys, time, urllib.request

D = os.path.join(os.path.dirname(__file__), '..', 'data')
UA = {'User-Agent': 'weather-predictions-research/1.0'}

def fetch(url, tries=4):
    for a in range(tries):
        try:
            with urllib.request.urlopen(urllib.request.Request(url, headers=UA), timeout=60) as r:
                return json.loads(r.read())
        except Exception as e:
            time.sleep(3 * (a + 1))
    return None

def twc(start, end):
    os.makedirs(f'{D}/twc', exist_ok=True)
    d = start
    while d <= end:
        for scope in ('primary', 'international'):
            p = f'{D}/twc/{scope}_{d}.json'
            if not os.path.exists(p) or d >= (dt.date.today() - dt.timedelta(days=3)).isoformat():
                j = fetch(f'https://weather.com/kalshi/api/climate/{scope}?date={d}')
                if j is not None: json.dump(j, open(p, 'w'))
                time.sleep(0.7)
        d = (dt.date.fromisoformat(d) + dt.timedelta(days=1)).isoformat()

def iem_cli(stations, years):
    os.makedirs(f'{D}/iem_cli', exist_ok=True)
    for st in stations:
        for y in years:
            p = f'{D}/iem_cli/{st}_{y}.json'
            if os.path.exists(p) and y < dt.date.today().year: continue
            j = fetch(f'https://mesonet.agron.iastate.edu/json/cli.py?station={st}&year={y}')
            if j is not None: json.dump(j, open(p, 'w'))
            time.sleep(0.3)

if __name__ == '__main__':
    what = sys.argv[1]
    if what == 'twc':
        twc(sys.argv[2], sys.argv[3])
    elif what == 'cli':
        sys.path.insert(0, os.path.join(os.path.dirname(__file__), '..'))
        import re
        src = open(os.path.join(os.path.dirname(__file__), '..', 'src', 'config', 'stations.gen.ts')).read()
        doms = re.findall(r'\["(K[A-Z0-9]{3}|P[A-Z]{3})", "([A-Z0-9]{3})"', src)
        iem_cli([d[0] for d in doms] + ['KNYC'], [int(y) for y in sys.argv[2].split(',')])
