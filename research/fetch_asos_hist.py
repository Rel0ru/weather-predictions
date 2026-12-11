"""Historical METAR/SPECI (raw text) per station from the IEM ASOS archive into data/asos/<ICAO>.csv."""
import os, re, sys, time, urllib.request
D = os.path.join(os.path.dirname(__file__), '..', 'data', 'asos')
os.makedirs(D, exist_ok=True)
src = open(os.path.join(os.path.dirname(__file__), '..', 'src', 'config', 'stations.gen.ts')).read()
ids = set(re.findall(r'"(K[A-Z0-9]{3}|P[A-Z]{3})"', src)) | {m for m in re.findall(r'"(K[A-Z0-9]{3})1M"', src)} | {'KNYC'}
y1, m1, d1 = sys.argv[1].split('-'); y2, m2, d2 = sys.argv[2].split('-')
for st in sorted(ids):
    out = f'{D}/{st}.csv'
    if os.path.exists(out): continue
    url = (f'https://mesonet.agron.iastate.edu/cgi-bin/request/asos.py?station={st[1:] if st.startswith("K") else st}&data=metar'
           f'&year1={y1}&month1={int(m1)}&day1={int(d1)}&year2={y2}&month2={int(m2)}&day2={int(d2)}&tz=Etc/UTC&format=onlycomma'
           f'&latlon=no&missing=M&trace=T&direct=no&report_type=3&report_type=4')
    for a in range(4):
        try:
            with urllib.request.urlopen(urllib.request.Request(url, headers={'User-Agent': 'weather-predictions-research/1.0'}), timeout=300) as r:
                data = r.read()
            open(out, 'wb').write(data); print(st, len(data), flush=True); break
        except Exception as e:
            print('retry', st, e, flush=True); time.sleep(10 * (a + 1))
    time.sleep(3)
