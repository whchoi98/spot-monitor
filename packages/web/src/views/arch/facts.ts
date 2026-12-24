import { CHAT, CONTEXT_STEPS, MIN_STEPS, PATH_STEPS, PREDICTION_STEPS, REGIONS, TOOL_NAMES, type Lang, type MessageParams } from '@spot-monitor/shared';

const HOURS_PER_DAY = 24;
/** Values the model reads as one token, from its config.json. */
const PATCH = 16;

/**
 * The numbers the explanations name. What the forecast rules define is counted from them; the
 * schedules, the request size and the figures of the model are written here and held to their
 * sources by facts.test.ts. The model's own come from the card and the config.json of
 * amazon/chronos-3-base at revision b65dbfd2, read on 2026-12-22.
 */
export const FACTS = {
  regions: REGIONS.length,
  apiPods: 2,
  /** how often an open screen asks again, and how often the API looks for a new file */
  refreshSec: 60,
  pricesMin: 10,
  scoresMin: 30,
  advisorHours: 6,
  /** the minute of every hour the forecast job starts at */
  forecastMinute: 25,
  /** the minute of every hour the GPU server of the forecast starts at */
  gpuMinute: 22,
  /** series in one request to the model */
  chunk: 1024,
  minSteps: MIN_STEPS,
  contextSteps: CONTEXT_STEPS,
  contextDays: CONTEXT_STEPS / HOURS_PER_DAY,
  contextPatches: CONTEXT_STEPS / PATCH,
  horizonSteps: PREDICTION_STEPS,
  horizonDays: PREDICTION_STEPS / HOURS_PER_DAY,
  /** points in time a stored forecast has */
  pathSteps: PATH_STEPS.length,
  tools: TOOL_NAMES.length,
  modelCalls: CHAT.maxModelCalls,
  patch: PATCH,
  layers: 24,
  quantiles: 103,
  /** millions of parameters */
  paramsM: 473,
  fileMB: 947,
} as const;

/** The last day of the data the model was trained on, from its card. */
export const TRAINED_TO = '2025-01-15';

/** Millions as each language counts them: 473 is '4억 7,300만' and '473 million'. */
function millions(lang: Lang, m: number): string {
  if (lang === 'en') return `${m} million`;
  const [eok, man] = [Math.floor(m / 100), (m % 100) * 100];
  return [eok > 0 ? `${eok}억` : '', man > 0 ? `${man.toLocaleString(lang)}만` : ''].filter(Boolean).join(' ');
}

/** The values of every {name} the messages of this screen take from FACTS. */
export function archParams(lang: Lang): MessageParams {
  const numbers = Object.entries(FACTS).map(([name, value]) => [name, value.toLocaleString(lang)] as const);
  return { ...Object.fromEntries(numbers), params: millions(lang, FACTS.paramsM) };
}
