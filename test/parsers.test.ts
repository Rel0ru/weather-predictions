import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { parseCli } from "../src/lib/cli";
import { cToF, parseMetar, roundF } from "../src/lib/metar";
import { climateDate, climateDayBounds, localToUtc } from "../src/lib/time";
import { extractBlocks } from "../src/collect/nbm";

const fx = (f: string) => readFileSync(new URL(`./fixtures/${f}`, import.meta.url), "utf8");

describe("parseMetar", () => {
  it("reads T-group tenths over the body temperature", () => {
    const p = parseMetar("SPECI KNYC 110559Z AUTO 10SM FEW025 BKN030 OVC038 07/02 A2966 RMK AO2 T00720022 $ ");
    expect(p.temp_c).toBe(7.2);
    expect(p.dewp_c).toBe(2.2);
    expect(p.temp_tenths).toBe(true);
  });
  it("reads negative temps, 6h/24h extremes, precip and wind", () => {
    const p = parseMetar(
      "METAR KMSP 111153Z 32015G25KT 10SM OVC020 M05/M09 A3001 RMK AO2 SLP180 P0003 60012 70045 T10501094 10017 21056 401171067 51015",
    );
    expect(p.temp_c).toBe(-5);
    expect(p.dewp_c).toBe(-9.4);
    expect(p.max6_c).toBe(1.7);
    expect(p.min6_c).toBe(-5.6);
    expect(p.max24_c).toBe(11.7);
    expect(p.min24_c).toBe(-6.7);
    expect(p.precip_in).toBe(0.03);
    expect(p.precip6_in).toBe(0.12);
    expect(p.precip24_in).toBe(0.45);
    expect(p.wdir).toBe(320);
    expect(p.wspd_kt).toBe(15);
    expect(p.wgst_kt).toBe(25);
  });
  it("converts like the ASOS whole-degree report", () => {
    expect(roundF(cToF(7.2))).toBe(45);
    expect(roundF(cToF(-17.5))).toBe(1); // 0.5F rounds away from zero
  });
});

describe("parseCli", () => {
  it("parses a daily CLI product", () => {
    const p = parseCli(fx("cli_stc.txt"));
    expect(p.cli_id).toBe("STC");
    expect(p.climate_date).toBe("2026-12-10");
    expect(p.period).toBe("yesterday");
    expect(p.high_f).toBe(40);
    expect(p.low_f).toBe(21);
    expect(p.precip_in).toBe(0);
    expect(p.snow_in).toBe(0);
    expect(p.max_wind_mph).toBe(16);
    expect(p.max_gust_mph).toBe(20);
  });
});

describe("climate days", () => {
  it("uses local standard time all year", () => {
    // NYC in July: EDT is UTC-4 but the climate day is EST midnight = 05:00Z
    expect(climateDayBounds("2026-07-04", "America/New_York")[0]).toBe(Date.UTC(2026, 6, 4, 5));
    expect(climateDate(Date.UTC(2026, 6, 5, 4, 30), "America/New_York")).toBe("2026-07-04");
    expect(climateDate(Date.UTC(2026, 11, 11, 4, 59), "America/New_York")).toBe("2026-12-10");
  });
  it("converts local wall time across DST", () => {
    expect(localToUtc("2026-07-04", 14, "America/New_York")).toBe(Date.UTC(2026, 6, 4, 18));
    expect(localToUtc("2026-12-11", 2, "America/New_York")).toBe(Date.UTC(2026, 11, 11, 7));
  });
});

describe("NBM block extraction", () => {
  it("returns only wanted stations, whole blocks", async () => {
    const text = fx("nbp_sample.txt");
    const stream = new Blob([text]).stream();
    const blocks = await extractBlocks(stream, new Set(["KNYC"]));
    expect(Object.keys(blocks)).toEqual(["KNYC"]);
    expect(blocks.KNYC.split("\n")[0]).toMatch(/KNYC\s+NBM\s+NBP GUIDANCE/);
    expect(blocks.KNYC).toMatch(/TXNP5/);
    expect(blocks.KNYC).not.toMatch(/KNYG/);
  });
});
