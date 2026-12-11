"""Downloads historical NBM text bulletins from AWS (noaa-nbm-grib2-pds) and keeps only our stations'
blocks, with S3 LastModified as the publication time. Output: data/nbm/<product>/<YYYYMMDDHH>.json
Usage: python3 research/fetch_nbm_hist.py START END [cycles=01,07,13,19] [products=nbs,nbp,nbh]
"""
import concurrent.futures as cf, datetime as dt, json, os, re, sys, urllib.request

B = 'https://noaa-nbm-grib2-pds.s3.amazonaws.com'
D = os.path.join(os.path.dirname(__file__), '..', 'data', 'nbm')
HEADER = re.compile(r'^\s*([A-Z0-9]{3,5})\s+NBM\s+(?:V[\d.]+\s+)?(NBH|NBS|NBE|NBP|NBX)\s+GUIDANCE')

def stations():
    src = open(os.path.join(os.path.dirname(__file__), '..', 'src', 'config', 'stations.gen.ts')).read()
    ids = set(re.findall(r'"(K[A-Z0-9]{3}|P[A-Z]{3})"', src))
    ids |= {m.replace('1M', '') for m in re.findall(r'"(K[A-Z0-9]{3})1M"', src)}
    ids |= {'KNYC', 'KDTW', 'KYIP', 'KPTK', 'KDET'}
    return ids

WANT = stations()

def one(product, day, hh):
    out = f'{D}/{product}/{day}{hh}.json'
    if os.path.exists(out): return 'skip'
    key = f'blend.{day}/{hh}/text/blend_{product}tx.t{hh}z'
    try:
        with urllib.request.urlopen(f'{B}/{key}', timeout=120) as r:
            lm = r.headers.get('Last-Modified'); etag = r.headers.get('ETag')
            blocks, cur, lines = {}, None, []
            for raw in r:
                line = raw.decode('latin-1').rstrip('\n')
                h = HEADER.match(line) if 'NBM' in line and len(line) < 80 else None
                if h:
                    if cur in WANT: blocks[cur] = '\n'.join(lines)
                    cur, lines = h[1], [line]
                elif cur in WANT:
                    lines.append(line)
            if cur in WANT: blocks[cur] = '\n'.join(lines)
    except Exception as e:
        return f'err {key} {e}'
    os.makedirs(os.path.dirname(out), exist_ok=True)
    json.dump({'s3_key': key, 'last_modified': lm, 'etag': etag, 'blocks': blocks}, open(out, 'w'))
    return f'{product} {day}{hh} {len(blocks)}'

if __name__ == '__main__':
    start, end = dt.date.fromisoformat(sys.argv[1]), dt.date.fromisoformat(sys.argv[2])
    cycles = (sys.argv[3] if len(sys.argv) > 3 else '01,07,13,19').split(',')
    products = (sys.argv[4] if len(sys.argv) > 4 else 'nbs,nbp,nbh').split(',')
    jobs = []
    d = end
    while d >= start:
        for hh in cycles:
            for p in products: jobs.append((p, d.strftime('%Y%m%d'), hh))
        d -= dt.timedelta(days=1)
    with cf.ThreadPoolExecutor(6) as ex:
        for i, res in enumerate(ex.map(lambda j: one(*j), jobs)):
            if i % 20 == 0 or res.startswith('err'): print(i, len(jobs), res, flush=True)
