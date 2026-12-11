import { INDEX_MEMBERS, TWC_DOMESTIC, TWC_INTERNATIONAL } from "./stations.gen";
import { CLI_STATIONS } from "./tracked";

export { INDEX_MEMBERS, TWC_DOMESTIC, TWC_INTERNATIONAL };

/** ICAO ids of the CLI stations the tracked series settle on. */
export function keptIcaos(): string[] {
  const set = new Set<string>(CLI_STATIONS);
  return TWC_DOMESTIC.filter((d) => set.has(d[1])).map((d) => d[0]);
}

/** Stations whose METARs we record: the tracked series' settlement stations only. */
export function metarStations(): string[] {
  return keptIcaos().sort();
}

/** Stations whose NBM text blocks we extract. */
export function nbmStations(): string[] {
  return keptIcaos().sort();
}

export function domesticByCli(cli: string) {
  return TWC_DOMESTIC.find((d) => d[1] === cli);
}

export function domesticByIcao(icao: string) {
  return TWC_DOMESTIC.find((d) => d[0] === icao);
}
