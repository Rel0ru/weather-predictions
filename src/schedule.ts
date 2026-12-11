import { collectCli } from "./collect/cli";
import { collectOpenMarkets, collectSeries, collectSettlements } from "./collect/kalshi";
import { collectMetar } from "./collect/metar";
import { collectHfMetar } from "./collect/hfMetar";
import { collectNbm } from "./collect/nbm";
import { collectTwc, collectTwcWeekly } from "./collect/twc";
import { collectIndexCalibrations, collectWeatherIndex } from "./collect/weatherIndex";
import { runCollector } from "./lib/state";
import { runPredictions } from "./engine/predict";
import { paperTrade, settlePaper } from "./trading/paper";

async function ensureStream(env: Env) {
  const stub = env.KALSHI_STREAM.get(env.KALSHI_STREAM.idFromName("main"));
  return await stub.fetch("https://do/ensure").then((r) => r.json());
}

export async function runSchedule(env: Env, when: number): Promise<void> {
  const minute = new Date(when).getUTCMinutes();
  const kalshi = async () => {
    await runCollector(env, "weather_index", () => collectWeatherIndex(env));
    const haveSeries = await env.DB.prepare("SELECT COUNT(*) AS n FROM series").first<{ n: number }>();
    if (minute % 60 === 7 || !haveSeries?.n) await runCollector(env, "series", () => collectSeries(env));
    if (minute % 60 === 9) await runCollector(env, "index_calibrations", () => collectIndexCalibrations(env));
    await runCollector(env, "open_markets", () => collectOpenMarkets(env));
    if (minute % 5 === 2) await runCollector(env, "settlements", () => collectSettlements(env));
  };
  const other = async () => {
    await runCollector(env, "metar", () => collectMetar(env));
    if (minute % 3 === 0) await runCollector(env, "cli", () => collectCli(env));
    if (minute % 5 === 2) await runCollector(env, "metar_hf", () => collectHfMetar(env));
    if (minute % 5 === 1) await runCollector(env, "twc", () => collectTwc(env, { deep: minute % 30 === 1 }));
    if (minute % 30 === 4) await runCollector(env, "twc_weekly", () => collectTwcWeekly(env));
  };
  const nbm = async () => {
    if (minute % 5 === 3) await runCollector(env, "nbm", () => collectNbm(env));
  };
  await Promise.all([
    kalshi(),
    other(),
    nbm(),
    runCollector(env, "stream", () => ensureStream(env)),
  ]);
  // Models run after this minute's inputs are in: hourly every minute, daily every 5 minutes.
  await runCollector(env, "predict", async () => {
    const now = Date.now();
    const res = await runPredictions(env, now, { temp: minute % 5 === 0, hourly: true });
    const paper = await paperTrade(env, res.rows, now);
    const settled = await settlePaper(env);
    return { events: res.events, stored: res.stored, paper, settled };
  });
}
