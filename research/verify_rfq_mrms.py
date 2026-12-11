"""Weather point markets (KXRFQRAIN*, settled) vs MRMS MultiSensor_QPE_01H_Pass2 at the point's cell."""
import collections, datetime as dt, gzip, json, math, os, random, re, sys, urllib.request
import numpy as np
import eccodes

D = os.path.join(os.path.dirname(__file__), '..', 'data')
CACHE = f'{D}/mrms'
os.makedirs(CACHE, exist_ok=True)
B = 'https://noaa-mrms-pds.s3.amazonaws.com/CONUS'
MON = {m: i + 1 for i, m in enumerate('JAN FEB MAR APR MAY JUN JUL AUG SEP OCT NOV DEC'.split())}
_grids = {}

def grid(product, end):  # end: datetime (UTC) of the hour's end
    key = (product, end)
    if key in _grids: return _grids[key]
    ymd, hms = end.strftime('%Y%m%d'), end.strftime('%H%M%S')
    name = f'MRMS_{product}_00.00_{ymd}-{hms}.grib2.gz'
    p = f'{CACHE}/{name}'
    if not os.path.exists(p):
        try: urllib.request.urlretrieve(f'{B}/{product}_00.00/{ymd}/{name}', p)
        except Exception as e:
            _grids[key] = None; return None
    with gzip.open(p) as f: data = f.read()
    h = eccodes.codes_new_from_message(data)
    ni, nj = eccodes.codes_get(h, 'Ni'), eccodes.codes_get(h, 'Nj')
    la1, lo1 = eccodes.codes_get(h, 'latitudeOfFirstGridPointInDegrees'), eccodes.codes_get(h, 'longitudeOfFirstGridPointInDegrees')
    dx, dy = eccodes.codes_get(h, 'iDirectionIncrementInDegrees'), eccodes.codes_get(h, 'jDirectionIncrementInDegrees')
    vals = eccodes.codes_get_values(h).reshape(nj, ni)
    eccodes.codes_release(h)
    g = (vals, la1, lo1 - 360 if lo1 > 180 else lo1, dx, dy)
    if len(_grids) > 60: _grids.clear()
    _grids[key] = g
    return g

def cell_value(g, lat, lon):
    vals, la1, lo1, dx, dy = g
    # la1/lo1 are the first cell CENTER (54.995, -129.995); cell edges are center ± dx/2
    j = math.floor((la1 + dy / 2 - lat) / dy + 1e-9)
    i = math.floor((lon - (lo1 - dx / 2)) / dx + 1e-9)
    return float(vals[j, i]), (abs(((la1 + dy / 2 - lat) / dy) % 1) < 1e-6 or abs(((lon - (lo1 - dx / 2)) / dx) % 1) < 1e-6)

def parse(t):
    m = re.match(r'KXRFQRAIN(HOURS)?-(\d+)([NS])(\d+)([EW])-(\d{2})([A-Z]{3})(\d{2})(\d{2})Z-(\d+)H-', t)
    lat = int(m[2]) / 1000 * (1 if m[3] == 'N' else -1)
    lon = int(m[4]) / 1000 * (1 if m[5] == 'E' else -1)
    start = dt.datetime(2000 + int(m[6]), MON[m[7]], int(m[8]), int(m[9]))
    return lat, lon, start, int(m[10])

def main(n=300, product='MultiSensor_QPE_01H_Pass2'):
    random.seed(1)
    out = {}
    for s in ('KXRFQRAINHOURS', 'KXRFQRAIN'):
        ms = [m for m in json.load(open(f'{D}/settled/{s}.json')) if m.get('result') in ('yes', 'no')]
        sample = random.sample(ms, min(n, len(ms)))
        st = collections.Counter(); ex = []
        for m in sample:
            lat, lon, start, hours = parse(m['ticker'])
            amounts = []; edge = False
            for k in range(hours):
                g = grid(product, start + dt.timedelta(hours=k + 1))
                if g is None: amounts.append(None); continue
                v, e = cell_value(g, lat, lon); edge |= e
                amounts.append(v if v >= 0 else None)
            if any(a is None for a in amounts): st['missing_hours'] += 1; continue
            if s == 'KXRFQRAINHOURS':
                val = sum(1 for a in amounts if a >= 0.254)
                kv = int(re.match(r'(\d+)', m['expiration_value'])[1])
            else:
                val = round(sum(amounts) / 25.4 + 1e-9, 2)
                kv = float(re.match(r'([\d.]+) in', m['expiration_value'])[1])
            st['n'] += 1
            same = (val == kv)
            st['value_match' if same else 'value_diff'] += 1
            # result recomputed from our value
            fl, cp = m.get('floor_strike'), m.get('cap_strike')
            r = val > fl if m['strike_type'] == 'greater' else (val < cp if m['strike_type'] == 'less' else fl <= val <= cp)
            st['result_match' if r == (m['result'] == 'yes') else 'result_diff'] += 1
            if not same and len(ex) < 6: ex.append((m['ticker'], m['expiration_value'], val, [round(a, 2) for a in amounts], 'edge' if edge else ''))
        out[s] = (dict(st), ex)
        print(s, dict(st), flush=True)
        for e in ex: print('   ', e)

if __name__ == '__main__':
    main(int(sys.argv[1]) if len(sys.argv) > 1 else 300, sys.argv[2] if len(sys.argv) > 2 else 'MultiSensor_QPE_01H_Pass2')
