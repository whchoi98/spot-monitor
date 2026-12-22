import { DAY_SEC, dayKey } from '@spot-monitor/shared';
import { PK_FORECAST_USE, forecastDaySk, forecastListSk, forecastVisitorSk } from '@spot-monitor/store';
import type { TableStore } from '@spot-monitor/store';

// How many explanations may be made: so many a UTC day for everyone together, and so many an
// hour for one visitor. A call is counted before it is made, by an atomic add, and the add is
// taken back when the count went over a limit. So several servers that count at the same time
// may refuse a call too many for a moment, and never let one through over the limit.

const COUNT = 'n';
const DAY_TTL_SEC = 90 * DAY_SEC;
const VISITOR_TTL_SEC = 2 * DAY_SEC;
const hourOf = (t: number): number => Math.floor(t / 3600);

export interface Limits {
  /**
   * Counts one call. `visitor` is null for a run of the daily list, which counts for the day
   * only. `at` is the time the call is counted for: now when left out. `limit-address` is the
   * answer of a caller that also counts by network address (the API does); the limits of the
   * table never give it.
   */
  reserve(visitor: string | null, at?: number): Promise<{ ok: true } | { ok: false; reason: 'limit-day' | 'limit-visitor' | 'limit-address' }>;
  /** Takes back a counted call that used nothing. `at` is the time it was counted for. */
  release(visitor: string | null, at?: number): Promise<void>;
  usage(): Promise<{ day: string; used: number; limit: number }>;
  /** How many calls the visitor has left in this hour. */
  visitorLeft(visitor: string): Promise<number>;
}

export function createLimits(o: { table: TableStore; now(): number; perDay: number; perVisitorHour: number }): Limits {
  const addDay = (at: number, by: number): Promise<number> =>
    o.table.addToItem(PK_FORECAST_USE, forecastDaySk(dayKey(at)), COUNT, by, { ttl: at + DAY_TTL_SEC });
  const addVisitor = (visitor: string, at: number, by: number): Promise<number> =>
    o.table.addToItem(PK_FORECAST_USE, forecastVisitorSk(visitor, hourOf(at)), COUNT, by, { ttl: at + VISITOR_TTL_SEC });
  const count = async (sk: string): Promise<number> => Math.max(0, (await o.table.getItem<{ n?: number }>(PK_FORECAST_USE, sk))?.n ?? 0);

  return {
    async reserve(visitor, at = o.now()) {
      if (visitor !== null && (await addVisitor(visitor, at, 1)) > o.perVisitorHour) {
        await addVisitor(visitor, at, -1);
        return { ok: false, reason: 'limit-visitor' };
      }
      if ((await addDay(at, 1)) > o.perDay) {
        await addDay(at, -1);
        if (visitor !== null) await addVisitor(visitor, at, -1);
        return { ok: false, reason: 'limit-day' };
      }
      return { ok: true };
    },
    async release(visitor, at = o.now()) {
      await addDay(at, -1);
      if (visitor !== null) await addVisitor(visitor, at, -1);
    },
    async usage() {
      const day = dayKey(o.now());
      return { day, used: await count(forecastDaySk(day)), limit: o.perDay };
    },
    async visitorLeft(visitor) {
      return Math.max(0, o.perVisitorHour - (await count(forecastVisitorSk(visitor, hourOf(o.now())))));
    },
  };
}

/**
 * How many calls a UTC day the forecast job makes for one pair of the daily list when a call was
 * sent and stored no explanation (a refusal, an answer that failed a check). Without it the
 * hourly job would call 24 times a day for a pair whose answer keeps failing.
 */
export const LIST_ATTEMPTS_PER_DAY = 2;
const ATTEMPT_TTL_SEC = 2 * DAY_SEC;

/** The calls of the UTC day of `at` for the pair that were sent and stored nothing. */
export async function listAttempts(table: TableStore, at: number, region: string, type: string): Promise<number> {
  return Math.max(0, (await table.getItem<{ n?: number }>(PK_FORECAST_USE, forecastListSk(dayKey(at), region, type)))?.n ?? 0);
}

/** Counts one such call. The count is in the table, so the Job of the next hour reads it. */
export async function noteListAttempt(table: TableStore, at: number, region: string, type: string): Promise<number> {
  return table.addToItem(PK_FORECAST_USE, forecastListSk(dayKey(at), region, type), COUNT, 1, { ttl: at + ATTEMPT_TTL_SEC });
}
