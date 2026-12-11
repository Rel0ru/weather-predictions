"""Rebuilds settlement values per series family from raw sources and compares them with Kalshi's
settled `expiration_value` and `result`. Prints a markdown report (used for docs/settlement.md).

Usage: python3 research/verify_settlement.py [family ...]
Families: mapping, temp, intl, rain, wind, snowm, rainm
"""
import collections, datetime as dt, glob, json, os, re, sys

D = os.path.join(os.path.dirname(__file__), '..', 'data')
MONTHS = {m: i + 1 for i, m in enumerate(['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'])}


def load_markets(series=None):
    out = collections.defaultdict(list)
    for sub in ('settled', 'historical'):
        for f in glob.glob(f'{D}/{sub}/*.json'):
            s = os.path.basename(f)[:-5]
            if series and not series(s): continue
            for m in json.load(open(f)):
                out[s].append(m)
    # de-duplicate by ticker (live and historical can overlap)
    for s in out:
        seen = {}
        for m in out[s]: seen[m['ticker']] = m
        out[s] = list(seen.values())
    return out


def num(v):
    try:
        return float(v)
    except (TypeError, ValueError):
        return None


def implied_result(m, v):
    """YES/NO implied by value v under the market's strike definition."""
    st, fl, cp = m.get('strike_type'), m.get('floor_strike'), m.get('cap_strike')
    if st == 'greater': return v > fl
    if st == 'greater_or_equal': return v >= fl
    if st == 'less': return v < cp
    if st == 'less_or_equal': return v <= cp
    if st == 'between': return fl <= v <= cp
    return None


def event_date(event_ticker):
    """Date in tickers like KXHIGHNY-26DEC09 -> 2026-12-09; KXRAINDNYC-261231 -> 2026-12-31."""
    part = event_ticker.split('-')[1]
    m = re.fullmatch(r'(\d{2})([A-Z]{3})(\d{2})', part)
    if m: return dt.date(2000 + int(m[1]), MONTHS[m[2]], int(m[3])).isoformat()
    m = re.fullmatch(r'(\d{2})(\d{2})(\d{2})', part)
    if m: return dt.date(2000 + int(m[1]), int(m[2]), int(m[3])).isoformat()
    m = re.fullmatch(r'(\d{2})([A-Z]{3})(\d{2})(\d{2})', part)  # hourly: 26DEC1102
    if m: return dt.date(2000 + int(m[1]), MONTHS[m[2]], int(m[3])).isoformat()
    return None


def event_value(markets):
    """Official numeric value for an event: first numeric expiration_value among its markets."""
    for m in markets:
        v = (m.get('expiration_value') or '').strip()
        if re.fullmatch(r'-?\d+(\.\d+)?', v): return float(v)
    return None


# ---------------------------------------------------------------- result mapping (all families)
def check_mapping(all_markets):
    """Recompute YES/NO from expiration_value + strike for every settled market with a numeric value."""
    rows = []
    for s, ms in sorted(all_markets.items()):
        ok = bad = skip = 0
        bads = []
        by_ev = collections.defaultdict(list)
        for m in ms: by_ev[m['event_ticker']].append(m)
        for ev, group in by_ev.items():
            v = event_value(group)
            for m in group:
                if v is None or m.get('result') not in ('yes', 'no'):
                    skip += 1; continue
                r = implied_result(m, v)
                if r is None: skip += 1; continue
                if r == (m['result'] == 'yes'): ok += 1
                else:
                    bad += 1
                    if len(bads) < 3: bads.append((m['ticker'], m.get('strike_type'), m.get('floor_strike'), m.get('cap_strike'), v, m['result']))
        if ok + bad: rows.append((s, ok, bad, skip, bads))
    return rows


# ---------------------------------------------------------------- daily high / low (US, CLI via TWC)
def twc_tables(scope):
    out = {}
    for f in glob.glob(f'{D}/twc/{scope}_*.json'):
        date = os.path.basename(f)[len(scope) + 1:-5]
        out[date] = json.load(open(f))
    return out


def iem_cli():
    out = collections.defaultdict(dict)
    for f in glob.glob(f'{D}/iem_cli/*.json'):
        st = os.path.basename(f).split('_')[0]
        for r in json.load(open(f)).get('results', []):
            out[st][r['valid']] = r
    return out


def cli_station(rules):
    m = re.search(r'\(CLI([A-Z0-9]{3})\)', rules or '')
    return m[1] if m else None


def check_temp(all_markets):
    prim = twc_tables('primary')
    twc_by = {}
    for date, t in prim.items():
        for r in t.get('results', []):
            if r.get('data'): twc_by[(r['station']['cliId'], date)] = r['data']
    cli = iem_cli()
    rows = []
    for s, ms in sorted(all_markets.items()):
        if not re.match(r'^KX(HIGH|LOW)', s): continue
        kind = 'high' if 'HIGH' in s else 'low'
        by_ev = collections.defaultdict(list)
        for m in ms: by_ev[m['event_ticker']].append(m)
        stats = collections.Counter(); ex = []
        for ev, group in sorted(by_ev.items()):
            st = cli_station(group[0].get('rules_primary'))
            d = event_date(ev); v = event_value(group)
            if not st or not d or v is None: stats['unparsed'] += 1; continue
            stats['events'] += 1
            tw = twc_by.get((st, d))
            if tw:
                tv = tw.get('maxTemp' if kind == 'high' else 'minTemp')
                if tv is None: stats['twc_missing'] += 1
                elif float(tv) == v: stats['twc_match'] += 1
                else:
                    stats['twc_diff'] += 1
                    if len(ex) < 4: ex.append(f'{ev}: kalshi {v} twc {tv}')
            c = cli.get('K' + st, {}).get(d) or cli.get(st, {}).get(d)
            if c:
                cv = c.get(kind)
                if cv in (None, 'M'): stats['cli_missing'] += 1
                elif float(cv) == v: stats['cli_match'] += 1
                else:
                    stats['cli_diff'] += 1
                    if len(ex) < 4: ex.append(f'{ev}: kalshi {v} cli {cv} ({c.get("product")})')
        if stats['events']: rows.append((s, dict(stats), ex))
    return rows


# ---------------------------------------------------------------- international °C (TWC METAR-derived)
def check_intl(all_markets):
    intl = twc_tables('international')
    by = {}
    for date, t in intl.items():
        for r in t.get('results', []): by[(r['icao'], date)] = r
    rows = []
    for s, ms in sorted(all_markets.items()):
        m4 = re.match(r'^KX(HIGH|LOW)T?C?([A-Z]{4})$', s)
        if not m4 or not m4[2].startswith(('E', 'L', 'R', 'V', 'W', 'Y', 'Z', 'O', 'S', 'C', 'M')): continue
        icao = m4[2]; kind = 'maxTemp' if m4[1] == 'HIGH' else 'minTemp'
        if not any(k[0] == icao for k in by): continue
        by_ev = collections.defaultdict(list)
        for m in ms: by_ev[m['event_ticker']].append(m)
        stats = collections.Counter(); ex = []
        for ev, group in sorted(by_ev.items()):
            d = event_date(ev); v = event_value(group)
            if not d or v is None: stats['unparsed'] += 1; continue
            r = by.get((icao, d))
            if not r: continue
            stats['events'] += 1
            tv = r.get(kind)
            if tv is None: stats['twc_missing'] += 1
            elif float(tv) == v: stats['twc_match'] += 1
            else:
                stats['twc_diff'] += 1
                if len(ex) < 4: ex.append(f'{ev}: kalshi {v} twc {tv} ({r.get("status")})')
        if stats['events']: rows.append((s, dict(stats), ex))
    return rows


def fmt_rows(title, rows, cols):
    out = [f'### {title}', '', '| series | ' + ' | '.join(cols) + ' | examples of differences |', '|' + '---|' * (len(cols) + 2)]
    for s, st, ex in rows:
        out.append(f'| {s} | ' + ' | '.join(str(st.get(c, 0)) for c in cols) + ' | ' + '<br>'.join(ex[:3]) + ' |')
    return '\n'.join(out)


if __name__ == '__main__':
    fams = sys.argv[1:] or ['mapping', 'temp', 'intl']
    allm = load_markets()
    if 'mapping' in fams:
        rows = check_mapping(allm)
        tot_ok = sum(r[1] for r in rows); tot_bad = sum(r[2] for r in rows)
        print(f'### Result mapping (YES/NO recomputed from expiration_value and strike)\n\n{tot_ok} consistent, {tot_bad} inconsistent, across {len(rows)} series.\n')
        for s, ok, bad, skip, bads in rows:
            if bad: print(f'- {s}: {bad} inconsistent of {ok + bad}; e.g. {bads}')
        print()
    if 'temp' in fams:
        print(fmt_rows('US daily high/low vs TWC portal and NWS CLI (IEM archive)', check_temp(allm), ['events', 'twc_match', 'twc_diff', 'twc_missing', 'cli_match', 'cli_diff', 'cli_missing']))
        print()
    if 'intl' in fams:
        print(fmt_rows('International daily high/low (°C) vs TWC international table', check_intl(allm), ['events', 'twc_match', 'twc_diff', 'twc_missing']))
