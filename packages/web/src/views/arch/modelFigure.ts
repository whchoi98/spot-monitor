import { GRID_SEC, PATH_STEPS, gridSample, type SeriesForecast, type SeriesPoint } from '@spot-monitor/shared';
import { FACTS } from './facts.js';

// The drawing of one forecast: the last 14 days as the model reads them, hour by hour in patches
// of 16, then the model, then the range of the next 7 days. Pure: ModelPanel.tsx draws it.

/** The last 14 days: a whole number of patches. */
const HISTORY_HOURS = 336;

export const FIG_W = 1200;
export const FIG_H = 248;
/** Top and bottom of the values. */
export const PLOT = { top: 36, bottom: 204 } as const;
// an hour is as wide in the history as in the forecast
const PX_PER_HOUR = 1.6;
export const HIST = { x: 34, w: HISTORY_HOURS * PX_PER_HOUR } as const;
export const GATE = { x: 626, w: 128 } as const;
export const FAN = { x: 808, w: FACTS.horizonSteps * PX_PER_HOUR } as const;

export interface FigureEnd {
  value: number;
  y: number;
}

export interface Figure {
  /** false: a made-up shape, because there is nothing to show */
  real: boolean;
  /** the hourly values the model reads */
  points: Array<readonly [number, number]>;
  line: string;
  patches: Array<{ x: number; w: number }>;
  /** P10 to P90 */
  band: string;
  /** P50 */
  mid: string;
  /** the last values of the forecast */
  ends: { low: FigureEnd; mid: FigureEnd; high: FigureEnd };
}

export interface FigureInput {
  history: readonly SeriesPoint[];
  forecast: SeriesForecast;
  generatedAt: number;
}

/** A price that drifts with the hour of the day and the day of the week: a shape, not a price. */
function sample(): FigureInput {
  const generatedAt = HISTORY_HOURS * GRID_SEC;
  const at = (h: number): number => 1 + 0.12 * Math.sin((2 * Math.PI * h) / 24) + 0.16 * Math.sin((2 * Math.PI * h) / 168);
  const history = Array.from({ length: HISTORY_HOURS }, (_, i): SeriesPoint => [(i + 1) * GRID_SEC, at(i + 1 - HISTORY_HOURS)]);
  const path = PATH_STEPS.map((step) => ({ step, low: at(step) - 0.03 * Math.sqrt(step), mid: at(step), high: at(step) + 0.03 * Math.sqrt(step) }));
  return { history, forecast: { last: at(0), avg7: 1, historyDays: 14, horizons: [], path }, generatedAt };
}

const pathOf = (points: ReadonlyArray<readonly [number, number]>): string => points.map(([x, y], i) => `${i === 0 ? 'M' : 'L'}${x.toFixed(2)} ${y.toFixed(2)}`).join('');

function draw(input: FigureInput): Figure | null {
  const values = gridSample(input.history, input.generatedAt)?.slice(-HISTORY_HOURS);
  const { last } = input.forecast;
  const steps = input.forecast.path.filter((p) => [p.step, p.low, p.mid, p.high].every(Number.isFinite));
  const end = steps.at(-1);
  if (!values || !end || !Number.isFinite(last)) return null;

  const all = [...values, last, ...steps.flatMap((p) => [p.low, p.high])];
  const [min, max] = [Math.min(...all), Math.max(...all)];
  const y = (v: number): number => (max > min ? PLOT.bottom - ((v - min) / (max - min)) * (PLOT.bottom - PLOT.top) : (PLOT.top + PLOT.bottom) / 2);

  // an hour takes its width up to its full hour: the newest one ends at the model
  const right = HIST.x + HIST.w;
  const points = values.map((v, i) => [right - (values.length - 1 - i + 0.5) * PX_PER_HOUR, y(v)] as const);
  const patches: Figure['patches'] = [];
  for (let to = values.length; to > 0; to -= FACTS.patch) {
    const hours = Math.min(FACTS.patch, to);
    patches.unshift({ x: right - (values.length - to + hours) * PX_PER_HOUR, w: hours * PX_PER_HOUR });
  }

  const x = (step: number): number => FAN.x + step * PX_PER_HOUR;
  const start = [FAN.x, y(last)] as const;
  const side = (of: 'low' | 'mid' | 'high') => steps.map((p) => [x(p.step), y(p[of])] as const);
  return {
    real: true,
    points,
    line: pathOf(points),
    patches,
    band: `${pathOf([start, ...side('high'), ...side('low').reverse()])}Z`,
    mid: pathOf([start, ...side('mid')]),
    ends: { low: { value: end.low, y: y(end.low) }, mid: { value: end.mid, y: y(end.mid) }, high: { value: end.high, y: y(end.high) } },
  };
}

/** The drawing of a forecast; of a made-up one when there is none or it cannot be drawn. */
export function figureOf(input: FigureInput | null): Figure {
  const real = input ? draw(input) : null;
  return real ?? { ...(draw(sample()) as Figure), real: false };
}

/** Moves labels at these heights (ascending) apart until each is `gap` from the next, about their common middle. */
export function spread(ys: readonly number[], gap: number): number[] {
  const out = [...ys];
  for (let i = 1; i < out.length; i += 1) out[i] = Math.max(out[i] as number, (out[i - 1] as number) + gap);
  const mean = (list: readonly number[]): number => list.reduce((sum, v) => sum + v, 0) / list.length;
  const shift = out.length > 0 ? mean(ys) - mean(out) : 0;
  return out.map((v) => v + shift);
}
