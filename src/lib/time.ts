// Time helpers. NWS climate days (CLI) run midnight-to-midnight local *standard* time all year.

const fmtCache = new Map<string, Intl.DateTimeFormat>();
function fmt(tz: string) {
  let f = fmtCache.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat("en-US", {
      timeZone: tz,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hourCycle: "h23",
    });
    fmtCache.set(tz, f);
  }
  return f;
}

export function localParts(ms: number, tz: string) {
  const parts = Object.fromEntries(fmt(tz).formatToParts(new Date(ms)).map((p) => [p.type, p.value]));
  return {
    year: +parts.year,
    month: +parts.month,
    day: +parts.day,
    hour: +parts.hour,
    minute: +parts.minute,
    second: +parts.second,
  };
}

/** UTC offset in minutes (local - UTC) at instant ms. */
export function tzOffsetMin(ms: number, tz: string): number {
  const p = localParts(ms, tz);
  const asUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
  return Math.round((asUtc - Math.floor(ms / 1000) * 1000) / 60000);
}

/** Standard-time offset (minutes) for a zone: the smaller of its January and July offsets. */
export function standardOffsetMin(tz: string, year = new Date().getUTCFullYear()): number {
  const jan = tzOffsetMin(Date.UTC(year, 0, 15, 12), tz);
  const jul = tzOffsetMin(Date.UTC(year, 6, 15, 12), tz);
  return Math.min(jan, jul);
}

export function ymd(y: number, m: number, d: number) {
  return `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
}

/** Climate date (local standard time) containing instant ms. */
export function climateDate(ms: number, tz: string): string {
  const off = standardOffsetMin(tz, new Date(ms).getUTCFullYear());
  const d = new Date(ms + off * 60000);
  return ymd(d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate());
}

/** [start, end) UTC ms of a climate date in local standard time. */
export function climateDayBounds(date: string, tz: string): [number, number] {
  const [y, m, d] = date.split("-").map(Number);
  const off = standardOffsetMin(tz, y);
  const start = Date.UTC(y, m - 1, d) - off * 60000;
  return [start, start + 86400000];
}

export function addDays(date: string, n: number): string {
  const [y, m, d] = date.split("-").map(Number);
  const t = new Date(Date.UTC(y, m - 1, d) + n * 86400000);
  return ymd(t.getUTCFullYear(), t.getUTCMonth() + 1, t.getUTCDate());
}

/** Local wall-clock date (DST-aware) for instant ms. */
export function localDate(ms: number, tz: string): string {
  const p = localParts(ms, tz);
  return ymd(p.year, p.month, p.day);
}

/** UTC ms for a local wall-clock time in tz (DST-aware). */
export function localToUtc(date: string, hour: number, tz: string, minute = 0): number {
  const [y, m, d] = date.split("-").map(Number);
  const guess = Date.UTC(y, m - 1, d, hour, minute);
  const off1 = tzOffsetMin(guess, tz);
  const t1 = guess - off1 * 60000;
  const off2 = tzOffsetMin(t1, tz);
  return guess - off2 * 60000;
}
