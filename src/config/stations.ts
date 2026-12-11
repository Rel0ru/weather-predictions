import { INDEX_MEMBERS, TWC_DOMESTIC, TWC_INTERNATIONAL } from "./stations.gen";

export { INDEX_MEMBERS, TWC_DOMESTIC, TWC_INTERNATIONAL };

// Stations named in wind-series rules that are not otherwise in the lists.
const EXTRA = ["KNYC", "KDTW", "KYIP", "KPTK", "KDET"];

/** Every station whose METARs we record: settlement stations, index members, upwind/nearby context. */
export function metarStations(): string[] {
  const s = new Set<string>();
  for (const [icao] of TWC_DOMESTIC) s.add(icao);
  for (const [icao] of TWC_INTERNATIONAL) s.add(icao);
  for (const list of Object.values(INDEX_MEMBERS)) for (const id of list) s.add(id.replace(/1M$/, ""));
  for (const e of EXTRA) s.add(e);
  return [...s].sort();
}

/** Stations whose NBM text blocks we extract (US only; NBM covers North America). */
export function nbmStations(): string[] {
  return metarStations().filter((s) => /^[KP]/.test(s));
}

export function domesticByCli(cli: string) {
  return TWC_DOMESTIC.find((d) => d[1] === cli);
}

export function domesticByIcao(icao: string) {
  return TWC_DOMESTIC.find((d) => d[0] === icao);
}
