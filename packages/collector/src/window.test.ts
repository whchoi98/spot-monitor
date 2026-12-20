import { describe, expect, it } from 'vitest';
import type { SpotPriceRecord } from './deps.js';
import type { PriceWindow } from './layers.js';
import { mergeWindow, WINDOW_SEC } from './window.js';

const rec = (type: string, az: string, ts: number, price: number): SpotPriceRecord => ({ type, az, ts, price });

describe('mergeWindow', () => {
  it('keeps the points since the start and the last one before it, which is the price in effect at the start', () => {
    const window: PriceWindow = { 'm7g.large': { a: [[100, 1], [200, 2], [300, 3]] } };
    const records = [rec('m7g.large', 'a', 400, 4), rec('m7g.large', 'b', 150, 9)];
    expect(mergeWindow(window, records, 250)).toEqual({ 'm7g.large': { a: [[200, 2], [300, 3], [400, 4]], b: [[150, 9]] } });
  });
  it('keeps a point at the start itself and nothing before it', () => {
    expect(mergeWindow({ 'm7g.large': { a: [[100, 1], [250, 2]] } }, [], 250)).toEqual({ 'm7g.large': { a: [[250, 2]] } });
  });
  it('stores a time once when a later run returns the price in effect again', () => {
    const window: PriceWindow = { 'm7g.large': { a: [[100, 1], [300, 3]] } };
    expect(mergeWindow(window, [rec('m7g.large', 'a', 300, 3), rec('m7g.large', 'a', 300, 3)], 0)).toEqual(window);
  });
  it('orders records that arrive out of order, also ones older than the points it has', () => {
    const out = mergeWindow({ 'm7g.large': { a: [[300, 3]] } }, [rec('m7g.large', 'a', 500, 5), rec('m7g.large', 'a', 200, 2), rec('m7g.large', 'a', 400, 4)], 0);
    expect(out).toEqual({ 'm7g.large': { a: [[200, 2], [300, 3], [400, 4], [500, 5]] } });
  });
  it('does not change the window it was given', () => {
    const window: PriceWindow = { 'm7g.large': { a: [[100, 1], [200, 2]] } };
    mergeWindow(window, [rec('m7g.large', 'a', 300, 3)], 250);
    expect(window).toEqual({ 'm7g.large': { a: [[100, 1], [200, 2]] } });
  });
  it('starts from nothing', () => {
    expect(mergeWindow({}, [], 100)).toEqual({});
    expect(mergeWindow({}, [rec('g6e.xlarge', 'c', 50, 1.2)], 100)).toEqual({ 'g6e.xlarge': { c: [[50, 1.2]] } });
  });
  it('covers seven days', () => {
    expect(WINDOW_SEC).toBe(7 * 86400);
  });
});
