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
            ev_v = event_value(group)
            for m in group:
                own = num((m.get('expiration_value') or '').strip())
                v = own if own is not None else ev_v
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


# ---------------------------------------------------------------- daily rain, wind, monthly totals
def station_of(rules):
    m = re.search(r'CLI([A-Z0-9]{3})\b', rules or '')
    if m: return m[1]
    m = re.search(r'\((K[A-Z0-9]{3})\)', rules or '')
    if m: return m[1][1:]
    if 'Central Park' in (rules or ''): return 'NYC'
    return None


def precip_val(v):
    if v in (None, 'M', ''): return None
    if v in ('T', 'TRACE'): return 0.0
    try: return float(v)
    except ValueError: return None


def check_rain(all_markets):
    prim = twc_tables('primary')
    twc_by = {}
    for date, t in prim.items():
        for r in t.get('results', []):
            if r.get('data'): twc_by[(r['station']['cliId'], date)] = r['data']
    cli = iem_cli()
    rows = []
    for s, ms in sorted(all_markets.items()):
        if not (s == 'KXRAIN' or re.match(r'^KXRAIND[A-Z]+$', s)): continue
        stats = collections.Counter(); ex = []
        for m in ms:
            st = station_of(m.get('rules_primary')); d = event_date(m['event_ticker'])
            v = num((m.get('expiration_value') or '').strip())
            if v is None and (m.get('expiration_value') or '').strip().lower() == 'no': v = 0.0
            if not st or not d or v is None: stats['unparsed'] += 1; continue
            stats['markets'] += 1
            tw = twc_by.get((st, d))
            if tw is not None:
                tv = tw.get('precipitation')
                tv = 0.0 if tv in ('T',) else num(tv)
                if tv is None: stats['twc_missing'] += 1
                elif abs(tv - v) < 1e-9: stats['twc_match'] += 1
                else:
                    stats['twc_diff'] += 1
                    if len(ex) < 4: ex.append(f"{m['ticker']}: kalshi {v} twc {tw.get('precipitation')}")
            c = cli.get('K' + st, {}).get(d)
            if c:
                cv = precip_val(c.get('precip'))
                if cv is None: stats['cli_missing'] += 1
                elif abs(cv - v) < 1e-9: stats['cli_match'] += 1
                else:
                    stats['cli_diff'] += 1
                    if len(ex) < 4: ex.append(f"{m['ticker']}: kalshi {v} cli {c.get('precip')}")
        if stats['markets']: rows.append((s, dict(stats), ex))
    return rows


def load_asos(icao):
    import csv
    p = f'{D}/asos/{icao}.csv'
    if not os.path.exists(p): return []
    out = []
    for r in csv.DictReader(open(p)):
        m = re.search(r'\s(\d{3}|VRB)(\d{2,3})(G\d{2,3})?KT\b', r['metar'])
        if m: out.append((r['valid'], int(m[2])))
    return out


def check_wind(all_markets):
    cli = iem_cli()
    rows = []
    for s, ms in sorted(all_markets.items()):
        if not s.startswith('KXWINDSPEED'): continue
        stats = collections.Counter(); ex = []
        by_ev = collections.defaultdict(list)
        for m in ms: by_ev[m['event_ticker']].append(m)
        for ev, group in sorted(by_ev.items()):
            r = group[0]['rules_primary']
            st = re.search(r'\((K[A-Z0-9]{3})\)', r)[1]
            rng = re.search(r'from ([A-Z][a-z]{2}) (\d+) to (?:([A-Z][a-z]{2}) )?(\d+), (\d{4})', r)
            y = int(rng[5]); m1 = MONTHS[rng[1].upper()]; m2 = MONTHS[(rng[3] or rng[1]).upper()]
            d1 = dt.date(y if m1 <= m2 else y - 1, m1, int(rng[2])); d2 = dt.date(y, m2, int(rng[4]))
            v = event_value(group)
            if v is None: continue
            stats['events'] += 1
            days = [(d1 + dt.timedelta(days=i)).isoformat() for i in range((d2 - d1).days + 1)]
            cl = [cli.get(st, {}).get(d, {}).get('highest_wind_speed') for d in days]
            clv = [x for x in cl if isinstance(x, (int, float))]
            cmax = max(clv) if clv else None
            # METAR sustained max, knots -> mph, over the LST days (approx: UTC-5..-8 ignored; whole UTC days)
            obs = load_asos(st)
            kts = [k for (t, k) in obs if days[0] <= t[:10] <= days[-1]]
            mmax = round(max(kts) * 1.15078) if kts else None
            if cmax is not None and cmax == v: stats['cli_match'] += 1
            else: stats['cli_diff'] += 1
            if mmax is not None and mmax == v: stats['metar_match'] += 1
            else: stats['metar_diff'] += 1
            ex.append(f'{ev}: kalshi {v} cli_max {cmax} ({len(clv)}/{len(days)} days) metar_max_mph {mmax}')
        if stats['events']: rows.append((s, dict(stats), ex))
    return rows


def check_monthly(all_markets, kind):
    cli = iem_cli()
    rows = []
    pat = r'^KXRAIN[A-Z]{3,4}M$' if kind == 'rain' else r'^KX[A-Z]{3,5}SNOWM$'
    for s, ms in sorted(all_markets.items()):
        if not re.match(pat, s): continue
        stats = collections.Counter(); ex = []
        by_ev = collections.defaultdict(list)
        for m in ms: by_ev[m['event_ticker']].append(m)
        for ev, group in sorted(by_ev.items()):
            st = station_of(group[0]['rules_primary']) or station_of(group[0].get('rules_secondary'))
            mm = re.fullmatch(r'(\d{2})([A-Z]{3})', ev.split('-')[1])
            v = event_value(group)
            if not mm: stats['unparsed'] += 1; continue
            if v is None:
                # no published value: check the YES/NO results against the CLI month total instead
                y, mo = 2000 + int(mm[1]), MONTHS[mm[2]]
                days = {d: r for d, r in cli.get('K' + (st or ''), {}).items() if d.startswith(f'{y}-{mo:02d}')}
                if st and days:
                    key = 'precip' if kind == 'rain' else 'snow'
                    tot = round(sum(precip_val(r.get(key)) or 0 for r in days.values()), 2)
                    ok = all(implied_result(m, tot) == (m['result'] == 'yes') for m in group if m.get('result') in ('yes', 'no'))
                    stats['no_value_results_consistent' if ok else 'no_value_results_inconsistent'] += 1
                    if not ok and len(ex) < 3: ex.append(f'{ev}: no value; CLI total {tot}; results {[(m["floor_strike"], m["result"]) for m in group]}')
                else: stats['unparsed'] += 1
                continue
            y, mo = 2000 + int(mm[1]), MONTHS[mm[2]]
            if not st:
                stats['no_station'] += 1
                if len(ex) < 2: ex.append(f"{ev}: station? {group[0]['rules_primary'][:90]}")
                continue
            days = {d: r for d, r in cli.get('K' + st, {}).items() if d.startswith(f'{y}-{mo:02d}')}
            if not days: stats['no_cli'] += 1; continue
            stats['events'] += 1
            key = 'precip' if kind == 'rain' else 'snow'
            tot = round(sum(precip_val(r.get(key)) or 0 for r in days.values()), 2)
            last = days[max(days)]
            mtd = precip_val(last.get(f'{key}_month'))
            if abs(tot - v) < 1e-9: stats['sum_match'] += 1
            else: stats['sum_diff'] += 1
            if mtd is not None and abs(mtd - v) < 1e-9: stats['mtd_match'] += 1
            else: stats['mtd_diff'] += 1
            if (abs(tot - v) > 1e-9 or mtd is None or abs(mtd - v) > 1e-9) and len(ex) < 3:
                ex.append(f'{ev}: kalshi {v} sum {tot} month-to-date {mtd} ({len(days)} days)')
        if stats['events'] or stats['no_station']: rows.append((s, dict(stats), ex))
    return rows


if __name__ == '__main__':
    fams = sys.argv[1:]
    allm = load_markets()
    if 'rain' in fams:
        print(fmt_rows('Daily rain vs TWC portal and NWS CLI (trace = 0)', check_rain(allm), ['markets', 'twc_match', 'twc_diff', 'twc_missing', 'cli_match', 'cli_diff', 'cli_missing'])); print()
    if 'wind' in fams:
        print(fmt_rows('Weekly max sustained wind vs CLI highest wind speed and METAR', check_wind(allm), ['events', 'cli_match', 'cli_diff', 'metar_match', 'metar_diff'])); print()
    if 'rainm' in fams:
        print(fmt_rows('Monthly precipitation vs sum of daily CLI and CLI month-to-date', check_monthly(allm, 'rain'), ['events', 'sum_match', 'sum_diff', 'mtd_match', 'mtd_diff', 'no_station', 'no_cli'])); print()
    if 'snowm' in fams:
        print(fmt_rows('Monthly snowfall vs sum of daily CLI and CLI month-to-date', check_monthly(allm, 'snow'), ['events', 'sum_match', 'sum_diff', 'mtd_match', 'mtd_diff', 'no_value_results_consistent', 'no_value_results_inconsistent', 'no_cli'])); print()
