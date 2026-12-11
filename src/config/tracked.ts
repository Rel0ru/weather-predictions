// The series this tool follows, and the inputs they need. Everything else is ignored.
// Chosen by trading activity: over 24 h these carried 79% of weather contracts traded (Dec 2026).

/** Series with order books: subscribed on the WebSocket, polled over REST, modelled. */
export const TRACKED_SERIES = ["KXRAIN", "KXTEMPNYCHS", "KXTEMPMIAH", "KXTEMPLAXHS", "KXTEMPCHIHS", "KXHIGHTHOU", "KXLOWTHOU"] as const;

/** Weather point markets: RFQ and lifecycle messages are recorded to R2 only. */
export const RFQ_SERIES = ["KXRFQRAIN", "KXRFQRAINHOURS"] as const;

export function isTracked(series: string): boolean {
  return (TRACKED_SERIES as readonly string[]).includes(series);
}

/** Market tickers of tracked series start with the series ticker and a dash. */
export function isTrackedTicker(ticker: string): boolean {
  const s = ticker.split("-")[0];
  return isTracked(s);
}

export function isRfqTicker(ticker: string): boolean {
  return ticker.startsWith("KXRFQRAIN");
}

/** Kalshi weather index cities behind the hourly series. */
export const INDEX_CITIES = ["nyc", "miami", "la-coastal", "chicago"] as const;

/** NWS CLI stations named by KXRAIN markets; Houston (HOU, Hobby) also settles KXHIGHTHOU / KXLOWTHOU. */
export const CLI_STATIONS = [
  "ABQ", "ATL", "AUS", "BOS", "CLE", "CLL", "CMH", "DCA", "DEN", "DFW", "DJT", "DTW", "EWR", "HOU", "IND", "LAS",
  "LAX", "LEX", "MCO", "MIA", "MKE", "MSP", "MSY", "NYC", "OKC", "ORD", "PHL", "PHX", "PIT", "PVD", "SAN", "SAT",
  "SDF", "SEA", "SFO", "SGF", "STL", "TPA", "TTN",
] as const;

/** NBM products the kept models read: hourly and short-range (rain, Houston), percentiles (Houston). */
export const NBM_PRODUCTS = ["nbh", "nbs", "nbp"] as const;
