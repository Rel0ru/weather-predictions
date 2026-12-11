import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { tempDistribution, TempFeatures } from "../src/model/tempDaily";
import { priceStrike, normCdf } from "../src/model/dist";
import { parseBlock } from "../src/model/nbm";
import { hourlyDistribution } from "../src/model/hourlyIndex";

const fx = (f: string) => readFileSync(new URL(`./fixtures/${f}`, import.meta.url), "utf8");

describe("daily temperature model matches the Python fit", () => {
  const cases = JSON.parse(fx("temp_parity.json")) as Array<{ kind: "high" | "low"; f: any; values: number[]; p: number[] }>;
  it.each(cases.map((c, i) => [i, c] as const))("case %i", (_i, c) => {
    const feats: TempFeatures = { ...c.f, kind: c.kind, f_extreme: null, txn: null, p50: null, obs_extreme_f: null };
    const d = tempDistribution(feats);
    c.values.forEach((v, j) => {
      const idx = Math.round((v - d.v0) / d.step);
      const got = idx >= 0 && idx < d.p.length ? d.p[idx] : 0;
      expect(Math.abs(got - c.p[j])).toBeLessThan(2e-6);
    });
  });
});

describe("strike pricing", () => {
  const d = { v0: 40, step: 1, p: [0.1, 0.2, 0.4, 0.2, 0.1] }; // 40..44
  it("prices Kalshi strike types", () => {
    expect(priceStrike(d, { strike_type: "greater", floor_strike: 42, cap_strike: null })).toBeCloseTo(0.3);
    expect(priceStrike(d, { strike_type: "less", floor_strike: null, cap_strike: 42 })).toBeCloseTo(0.3);
    expect(priceStrike(d, { strike_type: "between", floor_strike: 41, cap_strike: 42 })).toBeCloseTo(0.6);
    expect(priceStrike(d, { strike_type: "greater_or_equal", floor_strike: 43, cap_strike: null })).toBeCloseTo(0.3);
  });
  it("keeps an event's strikes consistent (brackets + tails sum to 1)", () => {
    const parts = [
      priceStrike(d, { strike_type: "less", floor_strike: null, cap_strike: 41 })!,
      priceStrike(d, { strike_type: "between", floor_strike: 41, cap_strike: 42 })!,
      priceStrike(d, { strike_type: "between", floor_strike: 43, cap_strike: 44 })!,
    ];
    expect(parts.reduce((a, b) => a + b, 0)).toBeCloseTo(1);
  });
  it("normal CDF is accurate", () => {
    expect(normCdf(0)).toBeCloseTo(0.5, 7);
    expect(normCdf(1.959964)).toBeCloseTo(0.975, 6);
    expect(normCdf(-3)).toBeCloseTo(0.0013499, 6);
  });
});

describe("NBM parser (TS) matches fixture layout", () => {
  it("parses NBS TXN and NBP percentiles", () => {
    const nbs = parseBlock(fx("nbs_knyc.txt").trimEnd())!;
    expect(nbs.product).toBe("NBS");
    const iTx = nbs.data.TXN.findIndex((v) => v !== null);
    expect(nbs.data.TXN[iTx]).toBe(42);
    expect(new Date(nbs.valid[iTx]).toISOString()).toBe("2026-12-11T12:00:00.000Z");
    const txt = fx("nbp_sample.txt");
    const blk = txt.slice(txt.indexOf(" KNYC"), txt.indexOf(" KNYG")).trimEnd();
    const nbp = parseBlock(blk)!;
    expect(nbp.data.TXNP5.slice(0, 4)).toEqual([43, 50, 41, 48]);
    expect(nbp.data.Q24P9[8]).toBe(299);
  });
  it("parses NBH hourly with day roll-over", () => {
    const nbh = parseBlock(fx("nbh_knyc.txt").trimEnd())!;
    expect(new Date(nbh.valid[0]).toISOString()).toBe("2026-12-10T14:00:00.000Z");
    expect(new Date(nbh.valid[nbh.valid.length - 1]).toISOString()).toBe("2026-12-11T14:00:00.000Z");
    expect(nbh.data.TMP.slice(0, 3)).toEqual([43, 46, 48]);
  });
});

describe("hourly index model", () => {
  it("centres near the current value and widens with lead", () => {
    const a = hourlyDistribution({ city: "nyc", lead_min: 10, it: 45, trend: 0, clim: 0, hour_utc: 7 });
    const b = hourlyDistribution({ city: "nyc", lead_min: 60, it: 45, trend: 0, clim: 0, hour_utc: 7 });
    const sd = (d: typeof a) => {
      const m = d.p.reduce((s, p, i) => s + p * (d.v0 + i * d.step), 0);
      return Math.sqrt(d.p.reduce((s, p, i) => s + p * (d.v0 + i * d.step - m) ** 2, 0));
    };
    expect(sd(b)).toBeGreaterThan(sd(a));
    expect(priceStrike(a, { strike_type: "greater", floor_strike: 44.99, cap_strike: null })!).toBeGreaterThan(0.5);
  });
});

import { rainProbability } from "../src/model/rainDaily";
describe("daily rain model matches the Python fit", () => {
  const cases = JSON.parse(fx("rain_parity.json")) as Array<{ f: any; p: number }>;
  it.each(cases.map((c, i) => [i, c] as const))("case %i", (_i, c) => {
    expect(Math.abs(rainProbability(c.f) - c.p)).toBeLessThan(1e-9);
  });
});
