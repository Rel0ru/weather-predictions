"""NBM text bulletin block parser (mirrors src/model/nbm.ts).

Columns are aligned by the right edge of each token in the UTC row; any row token whose right edge
matches a column belongs to that column. Valid time per column comes from the FHR row when present
(NBS, NBE, NBP, NBX), otherwise from the UTC hours with day roll-over (NBH)."""
import datetime as dt, re

HDR = re.compile(r'^\s*([A-Z0-9]{3,5})\s+NBM\s+(?:V[\d.]+\s+)?(NBH|NBS|NBE|NBP|NBX)\s+GUIDANCE\s+(\d{1,2})/(\d{1,2})/(\d{4})\s+(\d{2})(\d{2})\s+UTC')
TOK = re.compile(r'-?\d+')


def parse_block(text):
    lines = text.split('\n')
    h = HDR.match(lines[0])
    if not h: return None
    station, product = h[1], h[2]
    cycle = dt.datetime(int(h[5]), int(h[3]), int(h[4]), int(h[6]), tzinfo=dt.timezone.utc)
    rows = {}
    for ln in lines[1:]:
        if len(ln) < 6: continue
        label = ln[:6].strip().split(' ')[0] if ln[:6].strip() else ''
        if not label or not re.match(r'^[A-Z][A-Z0-9]{1,5}$', label): continue
        rows[label] = ln
    utc = rows.get('UTC')
    if not utc: return None
    body_start = len(utc) - len(utc[5:].lstrip()) if False else 5
    cols = [m.end() for m in TOK.finditer(utc, 5)]
    hours = [int(m.group()) for m in TOK.finditer(utc, 5)]
    if 'FHR' in rows:
        fl = rows['FHR']
        fh = {c: int(fl[max(c - 3, 3):c].replace('|', '').strip() or 'nan'.replace('nan', '-1')) for c in cols}
        valid = [cycle + dt.timedelta(hours=fh[c]) for c in cols]
    else:
        valid, day, prev = [], cycle.replace(hour=0), cycle.hour
        for hh in hours:
            if hh <= prev and valid: day += dt.timedelta(days=1)
            elif not valid and hh <= cycle.hour: day += dt.timedelta(days=1)
            prev = hh
            valid.append(day.replace(hour=hh))
    colidx = {c: i for i, c in enumerate(cols)}
    data = {}
    for label, ln in rows.items():
        if label in ('UTC', 'FHR', 'DT'): continue
        vals = [None] * len(cols)
        lab_end = ln.index(label) + len(label)
        for i, e in enumerate(cols):
            # fields are 3 characters wide, right-aligned at the column edge; 3-digit values can touch
            field = ln[max(e - 3, lab_end):e].replace('|', '').strip()
            if re.fullmatch(r'-?\d+', field): vals[i] = int(field)
        data[label] = vals
    return {'station': station, 'product': product, 'cycle': cycle, 'valid': valid, 'data': data}
