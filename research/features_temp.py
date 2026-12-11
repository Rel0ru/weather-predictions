"""Point-in-time feature set for daily high/low events.

Decision points: the availability time of each historical NBM cycle (S3 Last-Modified of the latest of
the NBH/NBS/NBP files used, + 3 min). For each CLI station and climate day whose end is after the decision
time (up to 48 h ahead), features use only NBM from that cycle and METARs reported before the decision.
Output: data/features_temp.jsonl
"""
import bisect, collections, csv, datetime as dt, email.utils, glob, json, math, os, re, sys
sys.path.insert(0, os.path.dirname(__file__))
from nbm_parse import parse_block

D = os.path.join(os.path.dirname(__file__), '..', 'data')
UTC = dt.timezone.utc
STD = {'America/New_York': -5, 'America/Chicago': -6, 'America/Denver': -7, 'America/Phoenix': -7,
       'America/Los_Angeles': -8, 'America/Anchorage': -9, 'Pacific/Honolulu': -10}
src = open(os.path.join(D, '..', 'src', 'config', 'stations.gen.ts')).read()
CLI2 = {cli: (icao, STD.get(tz, -5)) for icao, cli, city, tz in re.findall(r'\["([A-Z]{4})", "([A-Z0-9]{3})", "([^"]+)", "([^"]+)"\]', src)}
STATIONS = sorted(json.load(open(f'{D}/cli_series_map.json')))


def sg(s, d): v = int(d) / 10; return -v if s == '1' else v
def F(c): return c * 9 / 5 + 32


def load_obs(icao):
    """Sorted lists of (avail_ms, temp_c) for T-groups, and 6h max/min groups (report_ms, value_c)."""
    t, x6, n6 = [], [], []
    p = f'{D}/asos/{icao}.csv'
    if not os.path.exists(p): return t, x6, n6
    for r in csv.DictReader(open(p)):
        ts = dt.datetime.strptime(r['valid'], '%Y-%m-%d %H:%M').replace(tzinfo=UTC)
        ms = int(ts.timestamp() * 1000)
        rmk = r['metar'].split(' RMK ')[1] if ' RMK ' in r['metar'] else ''
        m = re.search(r'\bT([01])(\d{3})([01])(\d{3})\b', rmk)
        if m: t.append((ms, sg(m[1], m[2])))
        g = re.search(r'(?:^|\s)1([01])(\d{3})(?=\s|$)', rmk)
        if g: x6.append((ms, sg(g[1], g[2])))
        g = re.search(r'(?:^|\s)2([01])(\d{3})(?=\s|$)', rmk)
        if g: n6.append((ms, sg(g[1], g[2])))
    return sorted(t), sorted(x6), sorted(n6)


def load_cli(icao):
    out = {}
    for f in glob.glob(f'{D}/iem_cli/{icao}_*.json'):
        for r in json.load(open(f))['results']:
            if isinstance(r.get('high'), (int, float)) and isinstance(r.get('low'), (int, float)):
                out[r['valid']] = (r['high'], r['low'], r.get('high_normal'), r.get('low_normal'))
    return out


def load_nbm(product, key):
    p = f'{D}/nbm/{product}/{key}.json'
    if not os.path.exists(p): return None, None
    j = json.load(open(p))
    lm = email.utils.parsedate_to_datetime(j['last_modified']) if j.get('last_modified') else None
    return j['blocks'], lm


def series_of(block):
    """[(valid_ms, TMP, TSD)] from a parsed block."""
    if not block: return []
    d = block['data']; out = []
    for i, v in enumerate(block['valid']):
        tmp = d.get('TMP', [None] * len(block['valid']))[i]
        if tmp is None: continue
        tsd = (d.get('TSD') or [None] * len(block['valid']))[i]
        out.append((int(v.timestamp() * 1000), tmp, tsd if tsd is not None else 2))
    return out


def col_at(block, labels, pred):
    if not block: return {}
    for i, v in enumerate(block['valid']):
        if pred(v):
            vals = {l: (block['data'].get(l) or [None] * 99)[i] for l in labels}
            if any(x is not None for x in vals.values()): return vals
    return {}


def main():
    keys = sorted({os.path.basename(f)[:-5] for f in glob.glob(f'{D}/nbm/nbs/*.json')})
    obs = {cli: load_obs(CLI2[cli][0]) for cli in STATIONS}
    cli_out = {cli: load_cli(CLI2[cli][0]) for cli in STATIONS}
    n = 0
    with open(f'{D}/features_temp.jsonl', 'w') as out:
        for key in keys:
            nbs, lm_s = load_nbm('nbs', key)
            nbh, lm_h = load_nbm('nbh', key)
            nbp, lm_p = load_nbm('nbp', key)
            if not nbs or not lm_s: continue
            avail = max(x for x in (lm_s, lm_h, lm_p) if x) + dt.timedelta(minutes=3)
            t_ms = int(avail.timestamp() * 1000)
            for cli in STATIONS:
                icao, off = CLI2[cli]
                bs = parse_block(nbs.get(icao, '')) if nbs.get(icao) else None
                bh = parse_block(nbh.get(icao, '')) if nbh and nbh.get(icao) else None
                bp = parse_block(nbp.get(icao, '')) if nbp and nbp.get(icao) else None
                if not bs: continue
                hourly = series_of(bh)
                last_h = hourly[-1][0] if hourly else 0
                fc = hourly + [x for x in series_of(bs) if x[0] > last_h]
                local = avail + dt.timedelta(hours=off)
                for dd in range(0, 3):
                    day = (local.date() + dt.timedelta(days=dd))
                    start = int(dt.datetime(day.year, day.month, day.day, tzinfo=UTC).timestamp() * 1000) - off * 3600_000
                    end = start + 86400_000
                    if end <= t_ms or start - t_ms > 48 * 3600_000: continue
                    lab = cli_out[cli].get(day.isoformat())
                    if not lab: continue
                    lo_w = max(t_ms, start)
                    win = [x for x in fc if lo_w <= x[0] < end]
                    # observations before the decision (METAR availability ~2 min after report)
                    tt, x6, n6 = obs[cli]
                    i0 = bisect.bisect_left(tt, (start,)); i1 = bisect.bisect_left(tt, (t_ms - 120_000,))
                    temps = [c for _, c in tt[i0:i1]]
                    g_hi = [c for ms, c in x6 if start + 6 * 3600_000 <= ms < min(end, t_ms - 120_000)]
                    g_lo = [c for ms, c in n6 if start + 6 * 3600_000 <= ms < min(end, t_ms - 120_000)]
                    def at(v, hour): return v.hour == hour and start < v.timestamp() * 1000 <= end
                    txn_hi = col_at(bs, ['TXN', 'XND'], lambda v: v.hour == 0 and start + 12 * 3600_000 <= v.timestamp() * 1000 <= end)
                    txn_lo = col_at(bs, ['TXN', 'XND'], lambda v: v.hour == 12 and start <= v.timestamp() * 1000 <= start + 12 * 3600_000)
                    p_hi = col_at(bp, ['TXNP1', 'TXNP5', 'TXNP9', 'TXNSD'], lambda v: v.hour == 0 and start + 12 * 3600_000 <= v.timestamp() * 1000 <= end)
                    p_lo = col_at(bp, ['TXNP1', 'TXNP5', 'TXNP9', 'TXNSD'], lambda v: v.hour == 12 and start <= v.timestamp() * 1000 <= start + 12 * 3600_000)
                    rec = {
                        'station': cli, 'date': day.isoformat(), 'cycle': key, 't': t_ms,
                        'h_to_end': (end - t_ms) / 3.6e6, 'h_since_start': (t_ms - start) / 3.6e6,
                        'n_win': len(win),
                        'f_hmax': max((x[1] for x in win), default=None),
                        'tsd_hmax': max(win, key=lambda x: x[1])[2] if win else None,
                        'f_hmin': min((x[1] for x in win), default=None),
                        'tsd_hmin': min(win, key=lambda x: x[1])[2] if win else None,
                        'txn_hi': txn_hi.get('TXN'), 'xnd_hi': txn_hi.get('XND'),
                        'txn_lo': txn_lo.get('TXN'), 'xnd_lo': txn_lo.get('XND'),
                        'p_hi': [p_hi.get('TXNP1'), p_hi.get('TXNP5'), p_hi.get('TXNP9')] if p_hi else None,
                        'p_lo': [p_lo.get('TXNP1'), p_lo.get('TXNP5'), p_lo.get('TXNP9')] if p_lo else None,
                        'obs_max_f': F(max(temps)) if temps else None,
                        'obs_min_f': F(min(temps)) if temps else None,
                        'g6_max_f': F(max(g_hi)) if g_hi else None,
                        'g6_min_f': F(min(g_lo)) if g_lo else None,
                        'n_obs': len(temps),
                        'high': lab[0], 'low': lab[1], 'high_normal': lab[2], 'low_normal': lab[3],
                    }
                    out.write(json.dumps(rec) + '\n'); n += 1
    print('rows', n)

if __name__ == '__main__':
    main()
