import { PATH_STEPS, type SeriesForecast, type SeriesPoint } from '@spot-monitor/shared';
import { describe, expect, it } from 'vitest';
import { FAN, HIST, PLOT, figureOf, spread } from './modelFigure.js';

const HOUR = 3600;
const AT = 1_797_674_400; // a full hour

const forecast = (last: number, wide = 0.1): SeriesForecast => ({
  last,
  avg7: last,
  historyDays: 90,
  horizons: [],
  path: PATH_STEPS.map((step) => ({ step, low: last - (wide * step) / 168, mid: last, high: last + (wide * step) / 168 })),
});
/** A value every hour for the last `hours` hours, the hour of the forecast included. */
const hourly = (hours: number, value: (i: number) => number): SeriesPoint[] => Array.from({ length: hours }, (_, i) => [AT - (hours - 1 - i) * HOUR, value(i)] as SeriesPoint);
const finite = (d: string) => {
  expect(d).not.toMatch(/NaN|Infinity|undefined/);
  expect(d.length).toBeGreaterThan(0);
};

describe('figureOf', () => {
  it('shows the last 336 hours as 21 patches of 16 hours', () => {
    const figure = figureOf({ history: hourly(500, (i) => 1 + (i % 7) / 10), forecast: forecast(1.2), generatedAt: AT });
    expect(figure.real).toBe(true);
    expect(figure.points).toHaveLength(336);
    expect(figure.patches).toHaveLength(21);
    expect(new Set(figure.patches.map((p) => p.w.toFixed(3))).size).toBe(1);
    expect(figure.points[0]![0]).toBeGreaterThanOrEqual(HIST.x);
    expect(figure.points.at(-1)![0]).toBeLessThanOrEqual(HIST.x + HIST.w);
  });
  it('cuts a short history from its newest end: the first patch is the short one', () => {
    const { patches, points } = figureOf({ history: hourly(40, (i) => i), forecast: forecast(39), generatedAt: AT });
    expect(points).toHaveLength(40);
    expect(patches).toHaveLength(3);
    expect(patches[0]!.w).toBeCloseTo(patches[1]!.w / 2);
    expect(patches[1]!.w).toBeCloseTo(patches[2]!.w);
    // it stands at the right, next to the model
    expect(patches[2]!.x + patches[2]!.w).toBeCloseTo(HIST.x + HIST.w);
  });
  it('fills the hours between two changes with the value in effect', () => {
    const { points } = figureOf({ history: [[AT - 400 * HOUR, 1], [AT - 10 * HOUR, 2]], forecast: forecast(2), generatedAt: AT });
    expect(points).toHaveLength(336);
    expect(new Set(points.map((p) => p[1])).size).toBe(2);
  });
  it('has finite places inside the plot for a value that never changes', () => {
    for (const value of [0, 0.5]) {
      const figure = figureOf({ history: hourly(336, () => value), forecast: forecast(value, 0), generatedAt: AT });
      for (const d of [figure.line, figure.band, figure.mid]) finite(d);
      for (const [, y] of figure.points) {
        expect(y).toBeGreaterThanOrEqual(PLOT.top);
        expect(y).toBeLessThanOrEqual(PLOT.bottom);
      }
    }
  });
  it('keeps the history and the range on one scale, all of it inside the plot', () => {
    const figure = figureOf({ history: hourly(336, () => 1), forecast: forecast(1, 0.5), generatedAt: AT });
    const { low, mid, high } = figure.ends;
    expect([low.value, mid.value, high.value]).toEqual([0.5, 1, 1.5]);
    expect(high.y).toBeLessThan(mid.y);
    expect(mid.y).toBeLessThan(low.y);
    expect(high.y).toBeGreaterThanOrEqual(PLOT.top);
    expect(low.y).toBeLessThanOrEqual(PLOT.bottom);
    // the median equals the price now, so it is level with the history
    expect(mid.y).toBeCloseTo(figure.points.at(-1)![1]);
  });
  it('ends the range at the right edge, seven days after the forecast', () => {
    const { mid } = figureOf({ history: hourly(336, () => 1), forecast: forecast(1), generatedAt: AT });
    const xs = [...mid.matchAll(/[ML]([\d.]+)/g)].map((m) => Number(m[1]));
    expect(xs[0]).toBeCloseTo(FAN.x);
    expect(xs.at(-1)).toBeCloseTo(FAN.x + FAN.w);
    expect(xs).toHaveLength(PATH_STEPS.length + 1);
  });
  it('is a made-up shape, and says so, without data or with too little of it', () => {
    for (const input of [null, { history: hourly(3, () => 1), forecast: forecast(1), generatedAt: AT }, { history: hourly(100, () => 1), forecast: { ...forecast(1), path: [] }, generatedAt: AT }]) {
      const figure = figureOf(input);
      expect(figure.real).toBe(false);
      expect(figure.patches).toHaveLength(21);
      finite(figure.line);
      finite(figure.band);
    }
    // the same shape each time: it does not flicker
    expect(figureOf(null)).toEqual(figureOf(null));
  });
});

describe('spread', () => {
  it('leaves labels that are far enough apart where they are', () => {
    expect(spread([10, 50, 90], 14)).toEqual([10, 50, 90]);
  });
  it('moves labels that would cover each other apart around their middle', () => {
    expect(spread([50, 50, 50], 14)).toEqual([36, 50, 64]);
    const [a, b, c] = spread([10, 12, 60], 14) as [number, number, number];
    expect(b - a).toBeGreaterThanOrEqual(14);
    expect(c - b).toBeGreaterThanOrEqual(14);
  });
});
