# Settlement rebuild: method and results

Every series family's outcome is rebuilt from raw data and compared with Kalshi's settled
`expiration_value` and `result` before any model for it is used. Scripts are in `research/`;
data they download goes to `data/` (not committed). Checked 2026-12-11.

## Result mapping (all families)

`research/verify_settlement.py mapping` recomputes YES/NO from each market's own `expiration_value`
and its `strike_type` / `floor_strike` / `cap_strike`.

**21,849 settled markets across 88 series: 0 inconsistencies.** Semantics confirmed:
`greater` = strictly greater than floor, `less` = strictly less than cap, `between` = inclusive,
`greater_or_equal` (wind) = at least floor. Hourly strikes at `X.99` mean "above X.99".

## Daily high / low, US cities (KXHIGH*, KXLOWT*, …)

Rules name a CLI station (e.g. `CLINYC`) and "The Weather Company" (weather.com/kalshi), which relays
the NWS Daily Climate Report.

| Check | Result |
| --- | --- |
| Kalshi value vs NWS CLI (IEM archive, latest version) | 3,204 of 3,204 events, 48 series (Oct 5 – Dec 10, 2026) |
| Kalshi value vs TWC portal value today | 768 of 769 events with portal data; the one difference (KXLOWTSAN Oct 10: Kalshi 67, TWC now 70) is a later TWC revision, so settlement uses the value current at settlement |

Climate days are midnight to midnight **local standard time** all year.

How early the official number is knowable (`research/obs_vs_cli.py`, 23,227 station-days, 2026):

| Observation | Equals CLI high | Notes |
| --- | --- | --- |
| Max of hourly METAR T-group temps, °F rounded | 41% | 49% read 1 °F low, 10% 2+ °F low |
| Plus 6-hour max groups (1snTTT) | 93% | groups straddling the LST day boundary cause the misses |
| 24-hour max group in the ~23:51 LST METAR | **99.65%** (22,631 / 22,710) | min group: 97.75% (the low can occur after 23:51) |

So the official high is public from the 23:51 LST METAR, minutes before the 11:59 PM close and hours
before the CLI. During the day, the running maximum from hourly temps is a lower bound that usually
reads 0–2 °F low; the model treats that gap explicitly.

## International daily high / low (°C)

Rules name TWC's METAR-derived daily max/min (weather.com/kalshi international table, which we record).
**Not verifiable yet:** none of the 65 international series has a settled market in Kalshi's live or archived
data (checked 2026-12-11), so there is no history to compare against. The recorder stores every version of
the TWC international table and the station METARs, so the check can run once markets settle.

## Hourly temperature (KXTEMPNYCHS, KXTEMPCHIHS, KXTEMPLAXHS, KXTEMPMIAH)

Rules: "temperature recorded at <city> for <date> at <h> AM EST as reported by Synoptic Data",
calculated per the Kalshi Weather Index methodology. **The hour is Eastern for every city**
(Chicago and LA tickers too).

| Check | Result |
| --- | --- |
| Kalshi value vs index value at minute :00 ET (`/live_data/weather/{city}`) | 3,152 of 3,153 events (the miss is a minute with no published index point) |
| Index rebuilt from its per-station readings | 100% of 39,163 sampled minutes in 4 cities |

Rebuild formula (exact):
`index_F = round_half_up_2dp( ((Σ wᵢ·(Cᵢ − offsetᵢ)) / Σ wᵢ + city_reference_c) · 9/5 + 32 )`
over member stations with `code == "ok"`, where `Cᵢ` is the station reading in whole °C
(`temp_f` converted back and rounded to 4 dp), and weights/offsets come from the calibration in effect
(`/live_data/weather/{city}/calibrations`, re-estimated weekly). Because readings are whole °C,
the index moves on a lattice (0.36 °F steps with 5 equal-weight stations).

## Daily rain (KXRAIN, KXRAIND*)

Rules: total precipitation at the CLI station on the date, via TWC; trace and missing count as 0.

| Check | Result |
| --- | --- |
| Kalshi per-market value vs TWC portal (trace = 0) | 2,354 of 2,354 markets |
| vs NWS CLI (IEM) | 2,352 of 2,352 with data |

## Weekly max sustained wind (KXWINDSPEED*)

| Check | Result |
| --- | --- |
| Kalshi value vs max of the CLI "HIGHEST WIND SPEED" over the days in the rules | 8 of 8 events |
| vs max sustained wind in METARs (kt→mph) | 1 of 8: METAR winds are not the settlement number |

Markets can determine early once the threshold is reached.

## Monthly precipitation (KXRAIN*M)

Value = sum of daily CLI precipitation (trace = 0) for the month, as of determination. All differences
are explained: October values were published at 0.1" precision (2.61 → "2.6"), and December markets
whose threshold was crossed determined early with the month-to-date total at that time.

## Monthly snowfall (KX*SNOWM)

Rules name the CLI station in `rules_secondary` (e.g. CLIORD for Chicago, CLINYC Central Park). Checked on
last winter's archived markets (`/historical/markets`):

| Check | Result |
| --- | --- |
| Kalshi value vs sum of daily CLI snowfall (trace = 0) | 24 of 25 events; the exception (Denver Dec 2025: 6.6 vs 4.3) matches the CLI month-to-date figure, so the daily archive we summed is missing days |
| Events with no published value: results vs CLI month total | 15 of 15 consistent |

Jackson, WY (KXJACWSNOWM) uses the NWS NOWData portal rather than a CLI station and is not checked.

## Weather point markets (KXRFQRAIN, KXRFQRAINHOURS)

Rules: "as reported by the exchange's weather data provider for that point"; per the weather-RFQ docs,
NOAA MRMS MultiSensor QPE 01H Pass2 at the grid cell containing the point (rounded to 3 dp), with an
HRRR fallback for hours still missing 24 h after the window.

`research/verify_rfq_mrms.py` (random sample of settled markets, Dec 9–11, 2026):

| Series | Value reproduced | Result reproduced |
| --- | --- | --- |
| KXRFQRAINHOURS (hours with ≥ 0.254 mm) | 300 / 300 | 300 / 300 |
| KXRFQRAIN (total, inches rounded to 0.01) | 300 / 300 | 300 / 300 |

Cell lookup: MRMS cell centers sit at x.xx5; the cell containing a point is
`j = floor((55.0 − lat)/0.01)`, `i = floor((lon + 130.0)/0.01)`. This agrees with the earlier
997 / 1,000 result. Pass1 (~15 min after the hour) and radar-only (2-min) matched about 95% there.
