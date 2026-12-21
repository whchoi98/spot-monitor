import { describe, expect, it } from 'vitest';
import { PATH_STEPS } from '@spot-monitor/shared';
import { fakeEngine } from '../testing/fakes.js';
import { EngineError, predictAll } from './engine.js';
import type { EngineSeries } from './engine.js';

const series = (n: number): EngineSeries[] => Array.from({ length: n }, (_, i) => ({ id: `s${i}`, start: 1_800_000_000, values: [1, 2, 3, 4, 5 + i] }));

describe('EngineError', () => {
  it('says whether the server was not there or the request failed', () => {
    const e = new EngineError('unavailable', 'no answer');
    expect(e).toBeInstanceOf(Error);
    expect(e.kind).toBe('unavailable');
    expect(e.name).toBe('EngineError');
    expect(new EngineError('failed', 'x').kind).toBe('failed');
  });
});

describe('predictAll', () => {
  it('sends the series in pieces of the chunk size, in the order they came', async () => {
    const engine = fakeEngine();
    const all = series(600);
    const { rows, requests } = await predictAll(engine, all, 256);
    expect(requests).toBe(3);
    expect(engine.calls.map((c) => c.length)).toEqual([256, 256, 88]);
    expect(engine.calls.flat().map((s) => s.id)).toEqual(all.map((s) => s.id));
    expect(rows.size).toBe(600);
    expect([...rows.keys()]).toEqual(all.map((s) => s.id));
  });
  it('sends nothing for no series', async () => {
    const engine = fakeEngine();
    expect(await predictAll(engine, [], 256)).toEqual({ rows: new Map(), requests: 0 });
    expect(engine.calls).toEqual([]);
  });
  it('leaves out the series the engine did not answer for', async () => {
    const engine = fakeEngine({ drop: ['s1'] });
    const { rows } = await predictAll(engine, series(3), 2);
    expect([...rows.keys()]).toEqual(['s0', 's2']);
  });
  it('passes the error of a piece on and sends no later piece', async () => {
    const engine = fakeEngine({ fail: (piece) => (piece.some((s) => s.id === 's2') ? 'failed' : null) });
    await expect(predictAll(engine, series(6), 2)).rejects.toMatchObject({ name: 'EngineError', kind: 'failed' });
    expect(engine.calls).toHaveLength(2);
  });
});

describe('fakeEngine', () => {
  it('answers with 0.95, 1 and 1.08 times the last value at every stored step', async () => {
    const engine = fakeEngine({ model: 'chronos-3-base@test' });
    expect(await engine.start()).toEqual({ model: 'chronos-3-base@test' });
    const rows = (await engine.predict([{ id: 'a', start: 0, values: [1, 1, 1, 1, 2] }])).get('a') as number[][];
    expect(rows).toHaveLength(PATH_STEPS.length);
    for (const row of rows) {
      expect(row[0]).toBeCloseTo(1.9, 9);
      expect(row[1]).toBe(2);
      expect(row[2]).toBeCloseTo(2.16, 9);
    }
  });
  it('is not there when it is down', async () => {
    await expect(fakeEngine({ down: true }).start()).rejects.toMatchObject({ kind: 'unavailable' });
  });
});
