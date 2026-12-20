import { describe, expect, it } from 'vitest';
import { RateWindow, clientAddress } from './rateLimit.js';

const request = (forwarded: string | string[] | undefined, ip = '10.0.0.9') => ({ headers: { 'x-forwarded-for': forwarded }, ip });

describe('clientAddress', () => {
  it('reads the value CloudFront added: the second from the right', () => {
    expect(clientAddress(request('203.0.113.9, 198.51.100.7, 10.0.0.5'))).toBe('198.51.100.7');
    expect(clientAddress(request(' 198.51.100.7 ,10.0.0.5'))).toBe('198.51.100.7');
    expect(clientAddress(request(['203.0.113.9, 198.51.100.7', '10.0.0.5']))).toBe('198.51.100.7');
  });
  it('falls back to the address of the connection without two values', () => {
    expect(clientAddress(request('198.51.100.7'))).toBe('10.0.0.9');
    expect(clientAddress(request(undefined))).toBe('10.0.0.9');
    expect(clientAddress(request(' , '))).toBe('10.0.0.9');
  });
});

describe('RateWindow', () => {
  it('allows the limit and then tells how long to wait', () => {
    // 40 seconds into a minute
    const clock = { now: 100 * 60 + 40 };
    const window = new RateWindow({ limit: 3, windowSec: 60, now: () => clock.now });
    expect([window.hit('a'), window.hit('a'), window.hit('a')]).toEqual([0, 0, 0]);
    expect(window.hit('a')).toBe(20);
    expect(window.hit('b')).toBe(0);
    clock.now += 20;
    expect(window.hit('a')).toBe(0);
  });
  it('gives a place back to a request that did not need it', () => {
    const clock = { now: 100 * 60 + 40 };
    const window = new RateWindow({ limit: 2, windowSec: 60, now: () => clock.now });
    expect([window.hit('a'), window.hit('a')]).toEqual([0, 0]);
    expect(window.full('a')).toBe(true);
    window.release('a', clock.now);
    expect(window.full('a')).toBe(false);
    expect(window.hit('a')).toBe(0);
    expect(window.hit('a')).toBe(20);
    // a key that holds nothing stays at nothing
    window.release('b', clock.now);
    window.release('b', clock.now);
    expect([window.hit('b'), window.hit('b'), window.hit('b')]).toEqual([0, 0, 20]);
  });
  it('gives nothing back for a place of a window that is over', () => {
    const clock = { now: 100 * 60 + 59 };
    const window = new RateWindow({ limit: 1, windowSec: 60, now: () => clock.now });
    const takenAt = clock.now;
    expect(window.hit('a')).toBe(0);
    clock.now += 2;
    // the next window has a count of its own, and the old place is not taken from it
    expect(window.hit('a')).toBe(0);
    window.release('a', takenAt);
    expect(window.full('a')).toBe(true);
  });
  it('says once per key and window that a refusal is still to be reported', () => {
    const clock = { now: 100 * 60 + 40 };
    const window = new RateWindow({ limit: 1, windowSec: 60, now: () => clock.now });
    expect([window.firstRefusal('a'), window.firstRefusal('a'), window.firstRefusal('b'), window.firstRefusal('a')]).toEqual([true, false, true, false]);
    clock.now += 20;
    expect([window.firstRefusal('a'), window.firstRefusal('a')]).toEqual([true, false]);
  });
  it('reports the refusals of 1,000 keys in one window and no more: a flood of addresses does not become a flood of lines', () => {
    const window = new RateWindow({ limit: 1, windowSec: 60, now: () => 6000 });
    const reported = Array.from({ length: 1200 }, (_, i) => window.firstRefusal(`key-${i}`)).filter(Boolean).length;
    expect(reported).toBe(1000);
  });
  it('stops counting new keys beyond its size, and never refuses them', () => {
    const window = new RateWindow({ limit: 1, windowSec: 60, now: () => 0, maxKeys: 2 });
    expect([window.hit('a'), window.hit('b')]).toEqual([0, 0]);
    expect([window.hit('c'), window.hit('c'), window.hit('c')]).toEqual([0, 0, 0]);
    expect(window.hit('a')).toBe(60);
  });
});
