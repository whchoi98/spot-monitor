import { describe, expect, it } from 'vitest';
import { absoluteTime, clockOrDate, clockTime, durationText, relativeTime, shortDateTime } from './time.js';

const NOW = Date.UTC(2026, 11, 19, 10, 20, 0) / 1000;

describe('relativeTime', () => {
  it('shows a dash for a missing time', () => {
    expect(relativeTime('ko', null, NOW)).toBe('-');
  });
  it('reads as now within the first minute and for a time ahead of this clock', () => {
    expect(relativeTime('ko', NOW - 59, NOW)).toBe('지금');
    expect(relativeTime('en', NOW, NOW)).toBe('now');
    expect(relativeTime('en', NOW + 300, NOW)).toBe('now');
  });
  it('counts minutes, then hours up to two days, then days', () => {
    expect(relativeTime('ko', NOW - 60, NOW)).toBe('1분 전');
    expect(relativeTime('ko', NOW - 5 * 60 - 30, NOW)).toBe('5분 전');
    expect(relativeTime('en', NOW - 5 * 60, NOW)).toBe('5m ago');
    expect(relativeTime('ko', NOW - 3 * 3600, NOW)).toBe('3시간 전');
    expect(relativeTime('en', NOW - 3600, NOW)).toBe('1h ago');
    expect(relativeTime('ko', NOW - 47 * 3600, NOW)).toBe('47시간 전');
    expect(relativeTime('ko', NOW - 2 * 86400, NOW)).toBe('2일 전');
    expect(relativeTime('en', NOW - 3 * 86400, NOW)).toBe('3d ago');
  });
});

describe('clockTime', () => {
  it('gives hours and minutes on a 24-hour clock in the time zone', () => {
    expect(clockTime('ko', NOW, 'Asia/Seoul')).toBe('19:20');
    expect(clockTime('en', NOW, 'Asia/Seoul')).toBe('19:20');
    expect(clockTime('en', NOW + 4 * 3600 + 45 * 60, 'Asia/Seoul')).toBe('00:05');
  });
});

describe('absoluteTime', () => {
  it('gives the date, the time and the offset of the time zone', () => {
    expect(absoluteTime(NOW, 'Asia/Seoul')).toBe('2026-12-19 19:20 UTC+9');
    expect(absoluteTime(NOW, 'America/Los_Angeles')).toBe('2026-12-19 02:20 UTC-8');
    expect(absoluteTime(NOW, 'UTC')).toBe('2026-12-19 10:20 UTC');
  });
  it('moves the date with the time zone', () => {
    expect(absoluteTime(NOW + 5 * 3600, 'Asia/Seoul')).toBe('2026-12-20 00:20 UTC+9');
  });
});

describe('shortDateTime', () => {
  it('gives the day and the minute without the year, in the words of the language', () => {
    expect(shortDateTime('ko', 1_797_675_600, 'Asia/Seoul')).toBe('12월 19일 19:20');
    expect(shortDateTime('en', 1_797_675_600, 'Asia/Seoul')).toBe('Dec 19, 19:20');
    expect(shortDateTime('en', 1_797_675_600, 'UTC')).toBe('Dec 19, 10:20');
  });
});

describe('durationText', () => {
  it('names a step in minutes under an hour and in hours from there', () => {
    expect([1800, 3600, 7200, 21600].map((sec) => durationText('ko', sec))).toEqual(['30분', '1시간', '2시간', '6시간']);
    expect([1800, 3600, 7200].map((sec) => durationText('en', sec))).toEqual(['30 minutes', '1 hour', '2 hours']);
  });
});

describe('clockOrDate', () => {
  it('shows only the clock for a time on the same day', () => {
    expect(clockOrDate('ko', NOW - 3600, NOW, 'Asia/Seoul')).toBe('18:20');
  });
  it('shows the date as well for a time on another day', () => {
    expect(clockOrDate('ko', NOW - 86400, NOW, 'Asia/Seoul')).toBe('2026-12-18 19:20 UTC+9');
  });
  it('goes by the day of the time zone, not by 24 hours', () => {
    expect(clockOrDate('en', NOW - 20 * 3600, NOW, 'Asia/Seoul')).toBe('2026-12-18 23:20 UTC+9');
    expect(clockOrDate('en', NOW - 19 * 3600, NOW, 'Asia/Seoul')).toBe('00:20');
  });
});
