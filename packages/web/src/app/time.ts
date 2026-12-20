import { useSyncExternalStore } from 'react';
import type { Lang } from '@spot-monitor/shared';

const agoFormats = new Map<Lang, Intl.RelativeTimeFormat>();
const nowFormats = new Map<Lang, Intl.RelativeTimeFormat>();

function cached<T>(cache: Map<string, T>, key: string, make: () => T): T {
  let value = cache.get(key);
  if (value === undefined) {
    value = make();
    cache.set(key, value);
  }
  return value;
}

/**
 * '5분 전', '3h ago'; '-' when the time is unknown. Under a minute, and for a time ahead of
 * this clock, it reads as now. Hours run up to two days so that "1 day ago" never hides 40 hours.
 * The narrow form is the one the column names use ("24h change", "7d trend"), and it keeps an age
 * under a figure as narrow as the figure.
 */
export function relativeTime(lang: Lang, atSec: number | null, nowSec: number): string {
  if (atSec == null) return '-';
  const elapsed = Math.max(0, nowSec - atSec);
  if (elapsed < 60) {
    return cached(nowFormats, lang, () => new Intl.RelativeTimeFormat(lang, { numeric: 'auto', style: 'short' })).format(0, 'second');
  }
  const ago = cached(agoFormats, lang, () => new Intl.RelativeTimeFormat(lang, { numeric: 'always', style: 'narrow' }));
  if (elapsed < 3600) return ago.format(-Math.floor(elapsed / 60), 'minute');
  if (elapsed < 2 * 86400) return ago.format(-Math.floor(elapsed / 3600), 'hour');
  return ago.format(-Math.floor(elapsed / 86400), 'day');
}

const clockFormats = new Map<string, Intl.DateTimeFormat>();

/** '19:20' on a 24-hour clock, in the browser's time zone unless one is given. */
export function clockTime(lang: Lang, atSec: number, timeZone?: string): string {
  const format = cached(clockFormats, `${lang}|${timeZone ?? ''}`, () =>
    new Intl.DateTimeFormat(lang, { hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone }),
  );
  return format.format(atSec * 1000);
}

const partFormats = new Map<string, Intl.DateTimeFormat>();

/** '2026-12-19 19:20 UTC+9': the same in every language, in the browser's time zone unless one is given. */
export function absoluteTime(atSec: number, timeZone?: string): string {
  const format = cached(partFormats, timeZone ?? '', () =>
    new Intl.DateTimeFormat('en-US', {
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
      timeZone,
      timeZoneName: 'shortOffset',
    }),
  );
  const part: Record<string, string> = {};
  for (const { type, value } of format.formatToParts(atSec * 1000)) part[type] = value;
  const offset = (part['timeZoneName'] ?? 'GMT').replace('GMT', 'UTC').replace(/^UTC\+0$/, 'UTC');
  return `${part['year']}-${part['month']}-${part['day']} ${part['hour']}:${part['minute']} ${offset}`;
}

/**
 * '10:35' for a time on the same calendar day as `nowSec`, the full date and time for any other
 * day. For a moment the reader compares with a clock: when a region was collected, when the screen last asked.
 */
export function clockOrDate(lang: Lang, atSec: number, nowSec: number, timeZone?: string): string {
  const full = absoluteTime(atSec, timeZone);
  return full.slice(0, 10) === absoluteTime(nowSec, timeZone).slice(0, 10) ? clockTime(lang, atSec, timeZone) : full;
}

const dayFormats = new Map<string, Intl.DateTimeFormat>();

/** '12월 19일 19:20', 'Dec 19, 19:20': a time inside a chart's window, where the year adds nothing. */
export function shortDateTime(lang: Lang, atSec: number, timeZone?: string): string {
  const format = cached(dayFormats, `${lang}|${timeZone ?? ''}`, () =>
    new Intl.DateTimeFormat(lang, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone }),
  );
  return format.format(atSec * 1000);
}

const unitFormats = new Map<string, Intl.NumberFormat>();

/** '30분', '2 hours': a length of time in whole minutes under an hour and in hours from there. */
export function durationText(lang: Lang, sec: number): string {
  const unit = sec < 3600 ? 'minute' : 'hour';
  const format = cached(unitFormats, `${lang}|${unit}`, () => new Intl.NumberFormat(lang, { style: 'unit', unit, unitDisplay: 'long', maximumFractionDigits: 1 }));
  return format.format(sec / (unit === 'minute' ? 60 : 3600));
}

// One clock for every relative time on screen, ticking only while something shows one.
const TICK_MS = 30_000;
const watchers = new Set<() => void>();
let clockSec = Math.floor(Date.now() / 1000);
let ticker: ReturnType<typeof setInterval> | null = null;

function tick(): void {
  clockSec = Math.floor(Date.now() / 1000);
  for (const notify of watchers) notify();
}

function watch(notify: () => void): () => void {
  watchers.add(notify);
  if (ticker == null) {
    clockSec = Math.floor(Date.now() / 1000);
    ticker = setInterval(tick, TICK_MS);
  }
  return () => {
    watchers.delete(notify);
    if (watchers.size === 0 && ticker != null) {
      clearInterval(ticker);
      ticker = null;
    }
  };
}

/** The current time in epoch seconds, refreshed every 30 seconds. */
export function useNow(): number {
  return useSyncExternalStore(watch, () => clockSec);
}

// A second clock, for a time shown as hours and minutes: it changes when the minute does, not up to 30 seconds later.
const minuteWatchers = new Set<() => void>();
let minuteSec = Math.floor(Date.now() / 1000);
let minuteTimer: ReturnType<typeof setTimeout> | null = null;

function armMinute(): void {
  // a little past the boundary, so that a timer that fires early still reads the new minute
  minuteTimer = setTimeout(() => {
    minuteSec = Math.floor(Date.now() / 1000);
    armMinute();
    for (const notify of minuteWatchers) notify();
  }, 60_000 - (Date.now() % 60_000) + 20);
}

function watchMinute(notify: () => void): () => void {
  minuteWatchers.add(notify);
  if (minuteTimer == null) {
    minuteSec = Math.floor(Date.now() / 1000);
    armMinute();
  }
  return () => {
    minuteWatchers.delete(notify);
    if (minuteWatchers.size === 0 && minuteTimer != null) {
      clearTimeout(minuteTimer);
      minuteTimer = null;
    }
  };
}

/** The current time in epoch seconds, refreshed at every full minute. */
export function useMinuteClock(): number {
  return useSyncExternalStore(watchMinute, () => minuteSec);
}
