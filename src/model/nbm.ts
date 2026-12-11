// NBM text bulletin block parser (mirrors research/nbm_parse.py).
// Columns align on the right edge of each token in the UTC row. Valid times come from the FHR row
// when present (NBS, NBE, NBP, NBX), otherwise from UTC hours with day roll-over (NBH).

export interface NbmBlock {
  station: string;
  product: string;
  cycleMs: number;
  valid: number[]; // ms per column
  data: Record<string, Array<number | null>>;
}

const HDR = /^\s*([A-Z0-9]{3,5})\s+NBM\s+(?:V[\d.]+\s+)?(NBH|NBS|NBE|NBP|NBX)\s+GUIDANCE\s+(\d{1,2})\/(\d{1,2})\/(\d{4})\s+(\d{2})(\d{2})\s+UTC/;

function tokens(line: string, from: number): Array<{ end: number; v: number }> {
  const out: Array<{ end: number; v: number }> = [];
  const re = /-?\d+/g;
  re.lastIndex = from;
  let m: RegExpExecArray | null;
  while ((m = re.exec(line))) out.push({ end: m.index + m[0].length, v: parseInt(m[0], 10) });
  return out;
}

export function parseBlock(text: string): NbmBlock | null {
  const lines = text.split("\n");
  const h = lines[0]?.match(HDR);
  if (!h) return null;
  const cycleMs = Date.UTC(+h[5], +h[3] - 1, +h[4], +h[6]);
  const rows: Record<string, string> = {};
  for (const ln of lines.slice(1)) {
    if (ln.length < 6) continue;
    const head = ln.slice(0, 6).trim();
    if (!head) continue;
    const label = head.split(" ")[0];
    if (!/^[A-Z][A-Z0-9]{1,5}$/.test(label)) continue;
    rows[label] = ln;
  }
  const utc = rows.UTC;
  if (!utc) return null;
  const ut = tokens(utc, 5);
  const cols = ut.map((t) => t.end);
  let valid: number[];
  if (rows.FHR) {
    const fl = rows.FHR;
    valid = cols.map((c) => cycleMs + parseInt(fl.slice(Math.max(c - 3, 3), c).replace(/\|/g, "").trim(), 10) * 3600_000);
  } else {
    valid = [];
    const cycleHour = new Date(cycleMs).getUTCHours();
    let day = cycleMs - cycleHour * 3600_000;
    let prev = cycleHour;
    for (const { v: hh } of ut) {
      if (valid.length === 0 ? hh <= cycleHour : hh <= prev) day += 86400_000;
      prev = hh;
      valid.push(day + hh * 3600_000);
    }
  }
  const data: Record<string, Array<number | null>> = {};
  for (const [label, ln] of Object.entries(rows)) {
    if (label === "UTC" || label === "FHR" || label === "DT") continue;
    const vals: Array<number | null> = new Array(cols.length).fill(null);
    const labEnd = ln.indexOf(label) + label.length;
    cols.forEach((e, i) => {
      // fields are 3 characters wide, right-aligned at the column edge; 3-digit values can touch
      const field = ln.slice(Math.max(e - 3, labEnd), e).replace(/\|/g, "").trim();
      if (/^-?\d+$/.test(field)) vals[i] = parseInt(field, 10);
    });
    data[label] = vals;
  }
  return { station: h[1], product: h[2], cycleMs, valid, data };
}

/** [validMs, TMP, TSD] for columns with a temperature. */
export function tempSeries(b: NbmBlock | null): Array<[number, number, number]> {
  if (!b) return [];
  const tmp = b.data.TMP ?? [];
  const tsd = b.data.TSD ?? [];
  const out: Array<[number, number, number]> = [];
  b.valid.forEach((v, i) => {
    if (tmp[i] !== null && tmp[i] !== undefined) out.push([v, tmp[i] as number, (tsd[i] ?? 2) as number]);
  });
  return out;
}

/** First column whose valid time satisfies pred and has any of the labels; values by label. */
export function columnAt(b: NbmBlock | null, labels: string[], pred: (validMs: number) => boolean): Record<string, number | null> {
  if (!b) return {};
  for (let i = 0; i < b.valid.length; i++) {
    if (!pred(b.valid[i])) continue;
    const vals: Record<string, number | null> = {};
    let any = false;
    for (const l of labels) {
      const v = b.data[l]?.[i] ?? null;
      vals[l] = v;
      if (v !== null) any = true;
    }
    if (any) return vals;
  }
  return {};
}
