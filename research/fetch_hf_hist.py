"""Historical 5-minute high-frequency METARs (MADIS HFMETAR, via IEM report_type=1): data/asos_hf/<ICAO>.csv"""
import json, os, sys, time, urllib.request
D = os.path.join(os.path.dirname(__file__), '..', 'data')
os.makedirs(f'{D}/asos_hf', exist_ok=True)
sts = sorted(json.load(open(f'{D}/cli_series_map.json')))
y1, m1, d1 = sys.argv[1].split('-'); y2, m2, d2 = sys.argv[2].split('-')
for st in sts:
    out = f'{D}/asos_hf/K{st}.csv'
    if os.path.exists(out): continue
    url = (f'https://mesonet.agron.iastate.edu/cgi-bin/request/asos.py?station={st}&data=metar&year1={y1}&month1={int(m1)}&day1={int(d1)}'
           f'&year2={y2}&month2={int(m2)}&day2={int(d2)}&tz=Etc/UTC&format=onlycomma&latlon=no&missing=M&report_type=1')
    for a in range(5):
        try:
            data = urllib.request.urlopen(urllib.request.Request(url, headers={'User-Agent': 'weather-predictions-research/1.0'}), timeout=600).read()
            open(out, 'wb').write(data); print(st, len(data), flush=True); break
        except Exception as e:
            print('retry', st, e, flush=True); time.sleep(15 * (a + 1))
    time.sleep(3)
