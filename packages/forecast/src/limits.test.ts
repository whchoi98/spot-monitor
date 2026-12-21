import { describe, expect, it } from 'vitest';
import { MemoryTableStore, PK_FORECAST_USE, forecastDaySk, forecastVisitorSk } from '@spot-monitor/store';
import type { TableStore } from '@spot-monitor/store';
import { createLimits } from './limits.js';

const T0 = Date.UTC(2026, 11, 21, 10, 15, 0) / 1000;
const DAY = '2026-12-21';

function setup(o: { perDay: number; perVisitorHour: number; table?: TableStore }) {
  const table = o.table ?? new MemoryTableStore();
  const clock = { now: T0 };
  const limits = createLimits({ table, now: () => clock.now, perDay: o.perDay, perVisitorHour: o.perVisitorHour });
  const dayCount = async (day = DAY): Promise<number> => (await table.getItem<{ n: number }>(PK_FORECAST_USE, forecastDaySk(day)))?.n ?? 0;
  return { table, clock, limits, dayCount };
}

describe('createLimits', () => {
  it('refuses the call after the daily limit and leaves the counter at the limit', async () => {
    const { limits } = setup({ perDay: 2, perVisitorHour: 10 });
    expect(await limits.reserve('a')).toEqual({ ok: true });
    expect(await limits.reserve('b')).toEqual({ ok: true });
    expect(await limits.reserve('c')).toEqual({ ok: false, reason: 'limit-day' });
    expect(await limits.usage()).toEqual({ day: DAY, used: 2, limit: 2 });
  });
  it('does not charge a visitor for a call the daily limit refused', async () => {
    const { limits } = setup({ perDay: 1, perVisitorHour: 3 });
    await limits.reserve('a');
    expect(await limits.reserve('b')).toEqual({ ok: false, reason: 'limit-day' });
    expect(await limits.visitorLeft('b')).toBe(3);
  });
  it('refuses the second call of a visitor in the same hour without counting it for the day', async () => {
    const { limits, dayCount, clock } = setup({ perDay: 10, perVisitorHour: 1 });
    expect(await limits.reserve('a')).toEqual({ ok: true });
    clock.now += 1200;
    expect(await limits.reserve('a')).toEqual({ ok: false, reason: 'limit-visitor' });
    expect(await dayCount()).toBe(1);
    expect(await limits.visitorLeft('a')).toBe(0);
  });
  it('lets another visitor and the next hour through', async () => {
    const { limits, clock, dayCount } = setup({ perDay: 10, perVisitorHour: 1 });
    await limits.reserve('a');
    expect(await limits.reserve('b')).toEqual({ ok: true });
    expect(await limits.visitorLeft('c')).toBe(1);
    clock.now = T0 + 45 * 60; // 11:00
    expect(await limits.reserve('a')).toEqual({ ok: true });
    expect(await dayCount()).toBe(3);
  });
  it('counts a run of the daily list for the day only', async () => {
    const { limits, table, dayCount } = setup({ perDay: 10, perVisitorHour: 1 });
    expect(await limits.reserve(null)).toEqual({ ok: true });
    expect(await limits.reserve(null)).toEqual({ ok: true });
    expect(await dayCount()).toBe(2);
    expect((await table.queryItems(PK_FORECAST_USE)).map((i) => i.sk)).toEqual([forecastDaySk(DAY)]);
  });
  it('lets exactly the limit through when twenty calls arrive at once', async () => {
    const inner = new MemoryTableStore();
    const slow = new Proxy(inner, {
      get(target, prop) {
        if (prop !== 'addToItem') return Reflect.get(target, prop, target).bind?.(target) ?? Reflect.get(target, prop, target);
        return async (...args: Parameters<TableStore['addToItem']>) => {
          await new Promise((r) => setTimeout(r, Math.random() * 4));
          return target.addToItem(...args);
        };
      },
    }) as TableStore;
    const { limits, dayCount } = setup({ perDay: 5, perVisitorHour: 10, table: slow });
    const results = await Promise.all(Array.from({ length: 20 }, (_, i) => limits.reserve(`v${i}`)));
    expect(results.filter((r) => r.ok)).toHaveLength(5);
    expect(results.filter((r) => !r.ok).every((r) => !r.ok && r.reason === 'limit-day')).toBe(true);
    expect(await dayCount()).toBe(5);
    expect((await limits.usage()).used).toBe(5);
  });
  it('gives the counters an expiry time', async () => {
    const { limits, table } = setup({ perDay: 10, perVisitorHour: 2 });
    await limits.reserve('a');
    const day = await table.getItem<{ n: number; ttl: number }>(PK_FORECAST_USE, forecastDaySk(DAY));
    const visitor = await table.getItem<{ n: number; ttl: number }>(PK_FORECAST_USE, forecastVisitorSk('a', Math.floor(T0 / 3600)));
    expect(day).toEqual({ n: 1, ttl: T0 + 90 * 86_400 });
    expect(visitor).toEqual({ n: 1, ttl: T0 + 2 * 86_400 });
  });
  it('starts a new count at midnight UTC', async () => {
    const { limits, clock, dayCount } = setup({ perDay: 1, perVisitorHour: 10 });
    clock.now = Date.UTC(2026, 11, 21, 23, 59, 30) / 1000;
    expect(await limits.reserve('a')).toEqual({ ok: true });
    expect(await limits.reserve('b')).toEqual({ ok: false, reason: 'limit-day' });
    clock.now += 60;
    expect(await limits.usage()).toEqual({ day: '2026-12-22', used: 0, limit: 1 });
    expect(await limits.reserve('b')).toEqual({ ok: true });
    expect(await dayCount('2026-12-21')).toBe(1);
    expect(await dayCount('2026-12-22')).toBe(1);
  });
  it('gives a reserved call back', async () => {
    const { limits, dayCount, clock } = setup({ perDay: 2, perVisitorHour: 1 });
    await limits.reserve('a');
    await limits.reserve(null);
    const reservedAt = clock.now;
    clock.now += 3600; // the call ended in the next hour
    await limits.release('a', reservedAt);
    await limits.release(null, reservedAt);
    expect(await dayCount()).toBe(0);
    clock.now = reservedAt;
    expect(await limits.visitorLeft('a')).toBe(1);
  });
  it('reports no use and the full allowance before the first call', async () => {
    const { limits } = setup({ perDay: 300, perVisitorHour: 10 });
    expect(await limits.usage()).toEqual({ day: DAY, used: 0, limit: 300 });
    expect(await limits.visitorLeft('a')).toBe(10);
  });
});
