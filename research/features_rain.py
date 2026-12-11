"""Point-in-time features for daily rain events (CLI precipitation > 0, trace = 0).

Decision points: availability of each historical NBM cycle (+3 min). Inputs: NBH hourly PoP (P01) for the
remaining hours of the climate day, NBS 6-hour PoP (P06) beyond NBH's range, and METAR precipitation groups
reported before the decision. Output: data/features_rain.jsonl"""
import bisect, collections, csv, datetime as dt, email.utils, glob, json, os, re, sys
sys.path.insert(0, os.path.dirname(__file__))
from nbm_parse import parse_block

D = os.path.join(os.path.dirname(__file__), '..', 'data')
UTC = dt.timezone.utc
STD = {'America/New_York': -5, 'America/Chicago': -6, 'America/Denver': -7, 'America/Phoenix': -7, 'America/Los_Angeles': -8}
src = open(os.path.join(D, '..', 'src', 'config', 'stations.gen.ts')).read()
CLI2 = {cli: (icao, STD.get(tz, -5)) for icao, cli, city, tz in re.findall(r'\["([A-Z]{4})", "([A-Z0-9]{3})", "([^"]+)", "([^"]+)"\]', src)}
STATIONS = sorted({re.search(r'CLI([A-Z0-9]{3})', m['rules_primary'])[1] for m in json.load(open(f'{D}/settled/KXRAIN.json'))})


def load_precip(icao):
    """[(report_ms, inches)] from hourly P groups (precip since the last hourly report)."""
    out = []
    p = f'{D}/asos/{icao}.csv'
    if not os.path.exists(p): return out
    for r in csv.DictReader(open(p)):
        rmk = r['metar'].split(' RMK ')[1] if ' RMK ' in r['metar'] else ''
        m = re.search(r'(?:^|\s)P(\d{4})(?=\s|$)', rmk)
        if not m: continue
        ts = dt.datetime.strptime(r['valid'], '%Y-%m-%d %H:%M').replace(tzinfo=UTC)
        out.append((int(ts.timestamp() * 1000), int(m[1]) / 100))
    return sorted(out)


def load_cli(icao):
    out = {}
    for f in glob.glob(f'{D}/iem_cli/{icao}_*.json'):
        for r in json.load(open(f))['results']:
            v = r.get('precip')
            if v in ('T',): out[r['valid']] = 0.0
            elif isinstance(v, (int, float)): out[r['valid']] = float(v)
    return out


def nbm(product, key):
    p = f'{D}/nbm/{product}/{key}.json'
    if not os.path.exists(p): return None, None
    j = json.load(open(p))
    return j['blocks'], (email.utils.parsedate_to_datetime(j['last_modified']) if j.get('last_modified') else None)


def main():
    keys = sorted({os.path.basename(f)[:-5] for f in glob.glob(f'{D}/nbm/nbs/*.json')})
    precip = {c: load_precip(CLI2[c][0]) for c in STATIONS}
    cli = {c: load_cli(CLI2[c][0]) for c in STATIONS}
    n = 0
    with open(f'{D}/features_rain.jsonl', 'w') as out:
        for key in keys:
            nbs, lm_s = nbm('nbs', key); nbh, lm_h = nbm('nbh', key)
            if not nbs or not lm_s: continue
            avail = max(x for x in (lm_s, lm_h) if x) + dt.timedelta(minutes=3)
            t = int(avail.timestamp() * 1000)
            for c in STATIONS:
                icao, off = CLI2[c]
                bs = parse_block(nbs[icao]) if nbs.get(icao) else None
                bh = parse_block(nbh[icao]) if nbh and nbh.get(icao) else None
                if not bs: continue
                h_p = []
                if bh and 'P01' in bh['data']:
                    h_p = [(int(v.timestamp() * 1000), p) for v, p in zip(bh['valid'], bh['data']['P01']) if p is not None]
                last_h = h_p[-1][0] if h_p else 0
                s_p = [(int(v.timestamp() * 1000), p) for v, p in zip(bs['valid'], bs['data'].get('P06', [])) if p is not None]
                local = avail + dt.timedelta(hours=off)
                for dd in range(0, 3):
                    day = local.date() + dt.timedelta(days=dd)
                    start = int(dt.datetime(day.year, day.month, day.day, tzinfo=UTC).timestamp() * 1000) - off * 3600_000
                    end = start + 86400_000
                    if end <= t or start - t > 48 * 3600_000: continue
                    y = cli[c].get(day.isoformat())
                    if y is None: continue
                    lo = max(t, start)
                    # P01 is the probability for the hour ending at the valid time
                    hours = [p for v, p in h_p if lo < v <= end]
                    # P06 periods ending at v cover (v-6h, v]; use those ending after NBH coverage, overlapping the window
                    six = [p for v, p in s_p if v > max(last_h, lo) and v - 6 * 3600_000 < end]
                    obs = precip[c]
                    i0 = bisect.bisect_left(obs, (start + 1,)); i1 = bisect.bisect_left(obs, (t - 120_000,))
                    so_far = sum(p for _, p in obs[i0:i1])
                    rec = {'station': c, 'date': day.isoformat(), 'cycle': key, 't': t, 'h_to_end': (end - t) / 3.6e6,
                           'p01': hours, 'p06': six, 'so_far': so_far, 'y': 1 if y > 0 else 0, 'month': day.month}
                    out.write(json.dumps(rec) + '\n'); n += 1
    print('rows', n)


if __name__ == '__main__':
    main()
