// Parser for NWS Climatological Report (Daily) — CLI — product text.

export interface ParsedCli {
  cli_id: string | null;
  climate_date: string | null; // YYYY-MM-DD the report summarizes
  period: "yesterday" | "today" | null; // "TODAY" = intermediate report issued during the day
  valid_as_of: string | null;
  high_f: number | null;
  high_time: string | null;
  low_f: number | null;
  low_time: string | null;
  precip_in: number | null;
  precip_trace: boolean;
  snow_in: number | null;
  snow_trace: boolean;
  max_wind_mph: number | null;
  max_gust_mph: number | null;
  is_correction: boolean;
}

const MONTHS = ["JANUARY", "FEBRUARY", "MARCH", "APRIL", "MAY", "JUNE", "JULY", "AUGUST", "SEPTEMBER", "OCTOBER", "NOVEMBER", "DECEMBER"];

function valueAfter(line: string, label: RegExp): { v: number | null; trace: boolean; rest: string } | null {
  const m = line.match(label);
  if (!m) return null;
  const rest = line.slice((m.index ?? 0) + m[0].length);
  const tok = rest.trim().split(/\s+/)[0] ?? "";
  if (tok === "T") return { v: 0, trace: true, rest };
  if (tok === "MM" || tok === "M" || tok === "") return { v: null, trace: false, rest };
  const n = parseFloat(tok.replace(/R$/, ""));
  return { v: Number.isFinite(n) ? n : null, trace: false, rest };
}

export function parseCli(text: string): ParsedCli {
  const out: ParsedCli = {
    cli_id: null,
    climate_date: null,
    period: null,
    valid_as_of: null,
    high_f: null,
    high_time: null,
    low_f: null,
    low_time: null,
    precip_in: null,
    precip_trace: false,
    snow_in: null,
    snow_trace: false,
    max_wind_mph: null,
    max_gust_mph: null,
    is_correction: false,
  };
  const lines = text.split(/\r?\n/);
  const awips = lines.slice(0, 6).find((l) => /^CLI[A-Z0-9]{3}\s*$/.test(l.trim()));
  if (awips) out.cli_id = awips.trim().slice(3);
  const head = lines.slice(0, 12).join(" ");
  out.is_correction = /\bCC[A-Z]\b|CORRECTED|CORRECTION/.test(head);
  const sum = text.match(/CLIMATE SUMMARY FOR\s+([A-Z]+)\s+(\d{1,2})\s+(\d{4})/);
  if (sum) {
    const mi = MONTHS.indexOf(sum[1]);
    if (mi >= 0) out.climate_date = `${sum[3]}-${String(mi + 1).padStart(2, "0")}-${String(+sum[2]).padStart(2, "0")}`;
  }
  const asof = text.match(/VALID (?:AS OF|TODAY AS OF)\s+([0-9]{3,4}\s*[AP]M)/);
  if (asof) out.valid_as_of = asof[1];

  let section = "";
  for (const raw of lines) {
    const line = raw.replace(/\s+$/, "");
    const t = line.trim();
    if (/^TEMPERATURE \(F\)/.test(t)) section = "temp";
    else if (/^PRECIPITATION \(IN\)/.test(t)) section = "precip";
    else if (/^SNOWFALL \(IN\)/.test(t)) section = "snow";
    else if (/^DEGREE DAYS/.test(t)) section = "dd";
    else if (/^WIND \(MPH\)/.test(t)) section = "wind";
    else if (/^(SKY COVER|WEATHER CONDITIONS|RELATIVE HUMIDITY)/.test(t)) section = "other";

    if (section === "temp") {
      if (/^\s*(YESTERDAY|TODAY)\b/.test(line) && !out.period) out.period = /TODAY/.test(line) ? "today" : "yesterday";
      const mx = valueAfter(line, /^\s+MAXIMUM\s+/);
      if (mx && out.high_f === null) {
        out.high_f = mx.v;
        const tm = mx.rest.trim().split(/\s+/);
        out.high_time = tm[1] && /^(\d{3,4}|MM)$/.test(tm[1]) ? `${tm[1]} ${tm[2] ?? ""}`.trim() : null;
      }
      const mn = valueAfter(line, /^\s+MINIMUM\s+/);
      if (mn && out.low_f === null) {
        out.low_f = mn.v;
        const tm = mn.rest.trim().split(/\s+/);
        out.low_time = tm[1] && /^(\d{3,4}|MM)$/.test(tm[1]) ? `${tm[1]} ${tm[2] ?? ""}`.trim() : null;
      }
    } else if (section === "precip") {
      const p = valueAfter(line, /^\s+(YESTERDAY|TODAY)\s+/);
      if (p && out.precip_in === null && !out.precip_trace) {
        out.precip_in = p.v;
        out.precip_trace = p.trace;
      }
    } else if (section === "snow") {
      const s = valueAfter(line, /^\s+(YESTERDAY|TODAY)\s+/);
      if (s && out.snow_in === null && !out.snow_trace) {
        out.snow_in = s.v;
        out.snow_trace = s.trace;
      }
    } else if (section === "wind") {
      const w = line.match(/HIGHEST WIND SPEED\s+(\d+|MM)/);
      if (w && w[1] !== "MM") out.max_wind_mph = parseInt(w[1], 10);
      const g = line.match(/HIGHEST GUST SPEED\s+(\d+|MM)/);
      if (g && g[1] !== "MM") out.max_gust_mph = parseInt(g[1], 10);
    }
  }
  return out;
}
