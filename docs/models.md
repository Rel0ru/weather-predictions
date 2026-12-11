# Models and how they score

All models produce one probability distribution per event; every strike is priced from it, so an
event's strikes are always mutually consistent. Fitting uses only data from before the split date;
every input is restricted to what had arrived at the decision time (NBM files by S3 Last-Modified,
METARs by report time + 2 min, index values by publication). Scripts: `research/`.

## Daily high / low (`src/model/tempDaily.ts`, fit `research/fit_temp.py`)

In s-space (s = +1 highs, −1 lows): official value `H = round(max(O, R))`.

- `O`: observed extreme so far = `m0 + delta`, where `m0` is the rounded maximum of METAR T-group temps and
  in-day 6-hour groups. `delta` comes from an empirical table by source: the CLI uses 5-minute averages of
  1-minute readings (verified: 178/180 highs, 180/180 lows), which hourly readings miss by 0–3 °F.
- `R`: extreme over the rest of the climate day ~ Normal(μ, σ), with
  `μ = a_L + f_h + b_L·(TXN − f_h) + c_L·(NBP p50 − TXN)` and `σ = √(e_L² + (k_L·sd)²)`.
  `f_h` is the NBM hourly extreme over the remaining window, `sd = max(TSD, XND, NBP spread)`, and parameters vary by
  hours to the end of the day.

Training: 87,024 decision points (24 CLI stations, Dec 2025 – Sep 2026). Test: Oct 1 – Dec 10, 2026.

| Test (Oct 1 – Dec 10) | Log loss (exact degree) | Brier (2 °F brackets) |
| --- | --- | --- |
| Highs: model | 2.02 | 0.081 |
| Highs: climatology | 3.90 | 0.236 |
| Lows: model | 2.06 | 0.085 |
| Lows: climatology | 3.62 | 0.249 |

**Against Kalshi** (`research/backtest_market.py`), at the same moments on strikes with a two-sided quote,
the market mid is better. For highs, Brier was 0.113 for the market vs 0.155 for the model across 29,140
strike-moments, and the market won in every lead bucket. Simulated taker trading on model edges ≥ 4¢ after fees lost money.
Pooling the model with the market (logit average) did not beat the market alone.
See the Performance page for the current numbers, including lows.

Why: in-day, traders price from higher-frequency readings than hourly METARs (example: NYC Dec 5, market
87–91% on 65–66 °F at 4 pm with an hourly max of 66; final 66). Day-ahead, the market is sharper than NBM alone.

## Hourly index (`src/model/hourlyIndex.ts`, fit `research/fit_hourly.py`)

`V(H) = I(t) + a + b·trend30·(L/30) + c·clim + ε`, ε ~ N(0, σ_L). `I(t)` is the latest published index value.

| Lead | Model Brier | Persistence Brier |
| --- | --- | --- |
| 5 min | 0.027 | 0.029 |
| 30 min | 0.051 | 0.072 |
| 60 min | 0.075 | 0.119 |

(Test Dec 1–11, four cities, strikes around the truth.)

**Against Kalshi** (`research/backtest_hourly.py`, 480 sampled events): on quoted strikes the market mid
scored 0.094 vs the model 0.151, and simulated trading lost. Live, published index values arrive ~5–7 minutes after
the minute; the market evidently prices fresher information. Next step: compute the index ourselves from
per-station readings as they arrive (the exact formula is in `docs/settlement.md`).

## Daily rain (`src/model/rainDaily.ts`, fit `research/fit_rain.py`)

Rain already observed today (hourly or 5-minute METAR P groups ≥ 0.01") → `q_obs`. Otherwise a logistic
calibration of the NBM hourly/6-hour PoP over the remaining window, by lead.

| Test (Oct 1 – Dec 10) | Brier | Log loss |
| --- | --- | --- |
| Model, all stations | 0.058 | 0.186 |
| NBM PoP as published | 0.066 | 0.219 |
| Climatology | 0.256 | 0.709 |
| Model, where Kalshi quoted | 0.102 | |
| Market mid, same moments | 0.093 | |

Simulated trading lost $21 over 763 one-contract trades. On rain-onset days the market is already at
≥ 95¢ YES in 189 of 196 sampled markets when the first hourly METAR shows measurable rain
(`research/rain_onset.py`), so traders use faster data than hourly METARs.

## What this means

Every family tested so far is efficiently priced relative to public NBM guidance plus hourly METARs.
No live trading or quoting is warranted on these results. The recorder keeps building the
point-in-time history needed to test faster inputs:
- the index rebuilt from station readings as they arrive;
- 5-minute METARs (recorded live from 23 CLI stations);
- MRMS radar nowcasts for rain;
- HRRR runs;
- quote changes when new model runs land.
