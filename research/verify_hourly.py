"""Hourly temperature markets vs the Kalshi weather index: (1) settled value == index value at :00,
(2) index value rebuilt from per-station readings with the published weights/offsets."""
import collections, datetime as dt, json, os, re, sys, time, urllib.request
sys.path.insert(0, os.path.dirname(__file__))
from kalshi_client import get

D = os.path.join(os.path.dirname(__file__), '..', 'data')
SERIES = {'KXTEMPNYCHS': ('nyc', -5), 'KXTEMPCHIHS': ('chicago', -5), 'KXTEMPLAXHS': ('la-coastal', -5), 'KXTEMPMIAH': ('miami', -5)}
MON = {m: i + 1 for i, m in enumerate('JAN FEB MAR APR MAY JUN JUL AUG SEP OCT NOV DEC'.split())}

def index_day(city, day):
    p = f'{D}/index/{city}/{day}.json'
    if os.path.exists(p): return json.load(open(p))
    os.makedirs(os.path.dirname(p), exist_ok=True)
    f = int(dt.datetime.fromisoformat(day + 'T00:00:00+00:00').timestamp() * 1000)
    r = get(f'/live_data/weather/{city}?from={f}&to={f + 86400000 - 1}&detailed=true')
    json.dump(r, open(p, 'w'))
    return r

def main():
    report = []
    for s, (city, std_off) in SERIES.items():
        ms = json.load(open(f'{D}/settled_extra/{s}.json'))
        ev = collections.defaultdict(list)
        for m in ms: ev[m['event_ticker']].append(m)
        cal = get(f'/live_data/weather/{city}/calibrations')['calibrations']
        stats = collections.Counter(); ex = []; rebuild = collections.Counter(); rex = []
        pts = {}
        for e, group in sorted(ev.items()):
            mm = re.fullmatch(r'(\d{2})([A-Z]{3})(\d{2})(\d{2})', e.split('-')[1])
            local = dt.datetime(2000 + int(mm[1]), MON[mm[2]], int(mm[3]), int(mm[4]))
            utc = local - dt.timedelta(hours=std_off)
            day = utc.date().isoformat()
            if day not in pts:
                r = index_day(city, day)
                for p in r.get('timeseries', []): pts[p['t']] = p
            t = int(utc.replace(tzinfo=dt.timezone.utc).timestamp() * 1000)
            vals = [float(m['expiration_value']) for m in group if re.fullmatch(r'-?\d+(\.\d+)?', m.get('expiration_value') or '')]
            if not vals: stats['no_value'] += 1; continue
            v = vals[0]; p = pts.get(t)
            stats['events'] += 1
            if p and p.get('v') is not None and abs(p['v'] - v) < 0.006: stats['index_match'] += 1
            else:
                stats['index_diff'] += 1
                if len(ex) < 4: ex.append(f"{e}: kalshi {v} index {p.get('v') if p else None} {p.get('status') if p else 'no point'}")
            # Rebuild from stations: weighted mean of accepted readings + offsets, in C, then F.
            if p and p.get('stations'):
                c = max((c for c in cal if c['effective_at_ms'] <= t), key=lambda c: c['effective_at_ms'], default=None)
                if not c: continue
                w = {x['station_id']: (x['weight'], x['offset_c']) for x in c['stations']}
                acc = [(w[s_['station_id']], s_['temp_f']) for s_ in p['stations'] if s_.get('code') == 'ok' and s_['station_id'] in w and s_.get('temp_f') is not None]
                if not acc: continue
                tw = sum(a[0][0] for a in acc)
                cands = {}
                tc = lambda f: (f - 32) * 5 / 9
                base = sum(a[0][0] * (tc(a[1]) + a[0][1]) for a in acc) / tw
                cands['plus_offset'] = base * 9 / 5 + 32
                cands['plus_offset_plus_ref'] = (base + c.get('city_reference_c', 0)) * 9 / 5 + 32
                base2 = sum(a[0][0] * (tc(a[1]) - a[0][1]) for a in acc) / tw
                cands['minus_offset'] = base2 * 9 / 5 + 32
                cands['minus_offset_plus_ref'] = (base2 + c.get('city_reference_c', 0)) * 9 / 5 + 32
                for k, val in cands.items():
                    if abs(round(val, 2) - v) < 0.006: rebuild[k] += 1
                rebuild['n'] += 1
                if len(rex) < 2: rex.append((e, v, {k: round(x, 3) for k, x in cands.items()}, [(a[0], a[1]) for a in acc]))
        report.append((s, dict(stats), ex, dict(rebuild), rex))
    for r in report: print(json.dumps(r, default=str)[:1500])

main()
