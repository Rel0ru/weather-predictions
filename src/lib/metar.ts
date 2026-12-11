// METAR parsing for the groups that matter to settlement: temperature (T-group tenths), 6h/24h max-min,
// precipitation groups and wind.

export interface ParsedMetar {
  temp_c: number | null;
  dewp_c: number | null;
  temp_tenths: boolean;
  wdir: number | null;
  wspd_kt: number | null;
  wgst_kt: number | null;
  precip_in: number | null;
  precip6_in: number | null;
  precip24_in: number | null;
  max6_c: number | null;
  min6_c: number | null;
  max24_c: number | null;
  min24_c: number | null;
}

function signed(sign: string, digits: string): number {
  const v = parseInt(digits, 10) / 10;
  return sign === "1" ? -v : v;
}

export function parseMetar(raw: string): ParsedMetar {
  const out: ParsedMetar = {
    temp_c: null,
    dewp_c: null,
    temp_tenths: false,
    wdir: null,
    wspd_kt: null,
    wgst_kt: null,
    precip_in: null,
    precip6_in: null,
    precip24_in: null,
    max6_c: null,
    min6_c: null,
    max24_c: null,
    min24_c: null,
  };
  const [body, rmk = ""] = raw.split(/\sRMK\s/);
  const wind = body.match(/\s(\d{3}|VRB)(\d{2,3})(?:G(\d{2,3}))?KT\b/);
  if (wind) {
    out.wdir = wind[1] === "VRB" ? null : parseInt(wind[1], 10);
    out.wspd_kt = parseInt(wind[2], 10);
    out.wgst_kt = wind[3] ? parseInt(wind[3], 10) : null;
  }
  const td = body.match(/\s(M?\d{2})\/(M?\d{2})?\s/);
  if (td) {
    const c = (s: string) => (s.startsWith("M") ? -parseInt(s.slice(1), 10) : parseInt(s, 10));
    out.temp_c = c(td[1]);
    out.dewp_c = td[2] ? c(td[2]) : null;
  }
  const t = rmk.match(/\bT([01])(\d{3})(?:([01])(\d{3}))?\b/);
  if (t) {
    out.temp_c = signed(t[1], t[2]);
    if (t[3]) out.dewp_c = signed(t[3], t[4]);
    out.temp_tenths = true;
  }
  const g1 = rmk.match(/(?:^|\s)1([01])(\d{3})(?=\s|$)/);
  if (g1) out.max6_c = signed(g1[1], g1[2]);
  const g2 = rmk.match(/(?:^|\s)2([01])(\d{3})(?=\s|$)/);
  if (g2) out.min6_c = signed(g2[1], g2[2]);
  const g4 = rmk.match(/(?:^|\s)4([01])(\d{3})([01])(\d{3})(?=\s|$)/);
  if (g4) {
    out.max24_c = signed(g4[1], g4[2]);
    out.min24_c = signed(g4[3], g4[4]);
  }
  const p = rmk.match(/(?:^|\s)P(\d{4}|\/{4})(?=\s|$)/);
  if (p && !p[1].includes("/")) out.precip_in = parseInt(p[1], 10) / 100;
  const p6 = rmk.match(/(?:^|\s)6(\d{4}|\/{4})(?=\s|$)/);
  if (p6 && !p6[1].includes("/")) out.precip6_in = parseInt(p6[1], 10) / 100;
  const p24 = rmk.match(/(?:^|\s)7(\d{4}|\/{4})(?=\s|$)/);
  if (p24 && !p24[1].includes("/")) out.precip24_in = parseInt(p24[1], 10) / 100;
  return out;
}

export const cToF = (c: number) => (c * 9) / 5 + 32;
/** NWS-style rounding of a Fahrenheit value to a whole degree (half away from zero). */
export const roundF = (f: number) => (f >= 0 ? Math.floor(f + 0.5) : -Math.floor(-f + 0.5));
