import { createHmac } from 'node:crypto';
import { MemoryTableStore } from '@spot-monitor/store';
import { describe, expect, it } from 'vitest';
import { createPresence } from './presence.js';
import { createVisitorPass } from './visitorPass.js';

const NOW = 1_797_700_000;
const KEY = Buffer.alloc(32, 3);
const VISITOR = 'a'.repeat(32);

function setup(key: Buffer = KEY) {
  const clock = { now: NOW };
  return { clock, pass: createVisitorPass({ key, now: () => clock.now }) };
}

describe('createVisitorPass', () => {
  it('reads the visitor back from a value it issued, for 600 seconds', () => {
    const { pass, clock } = setup();
    const issued = pass.issue(VISITOR);
    expect(issued.exp).toBe(NOW + 600);
    expect(issued.pass).toMatch(/^p1\.\d+\.[0-9a-f]{32}\.[A-Za-z0-9_-]{43}$/);
    expect(pass.visitorOf(issued.pass)).toBe(VISITOR);
    clock.now += 599;
    expect(pass.visitorOf(issued.pass)).toBe(VISITOR);
  });
  it('reads nobody from a value that has run out', () => {
    const { pass, clock } = setup();
    const issued = pass.issue(VISITOR);
    clock.now += 601;
    expect(pass.visitorOf(issued.pass)).toBeNull();
  });
  it('keeps the time it is given instead of 600 seconds', () => {
    const clock = { now: NOW };
    const pass = createVisitorPass({ key: KEY, now: () => clock.now, ttlSec: 60 });
    const issued = pass.issue(VISITOR);
    expect(issued.exp).toBe(NOW + 60);
    clock.now += 61;
    expect(pass.visitorOf(issued.pass)).toBeNull();
  });
  it('reads nobody from a value with one character changed, wherever the character is', () => {
    const { pass } = setup();
    const issued = pass.issue(VISITOR).pass;
    for (let i = 0; i < issued.length; i++) {
      const other = issued[i] === 'b' ? 'c' : 'b';
      const changed = `${issued.slice(0, i)}${other}${issued.slice(i + 1)}`;
      expect(pass.visitorOf(changed), `character ${i}`).toBeNull();
    }
  });
  it('reads nobody from a later expiry or another visitor under the same signature', () => {
    const { pass } = setup();
    const [version, exp, visitor, mac] = pass.issue(VISITOR).pass.split('.');
    expect(pass.visitorOf(`${version}.${Number(exp) + 600}.${visitor}.${mac}`)).toBeNull();
    expect(pass.visitorOf(`${version}.${exp}.${'b'.repeat(32)}.${mac}`)).toBeNull();
  });
  it('reads nobody from the visitor cookie itself: a signature made for one purpose does not pass for the other', () => {
    const { pass, clock } = setup();
    const presence = createPresence({ table: new MemoryTableStore(), key: KEY, now: () => clock.now });
    const cookie = presence.issue();
    expect(presence.visitorOf(cookie)).not.toBeNull();
    expect(pass.visitorOf(cookie)).toBeNull();
    // the same body in the form of a pass, signed with the key of the cookie and with the undivided key
    const body = `p1.${NOW + 600}.${VISITOR}`;
    const cookieKey = createHmac('sha256', KEY).update('spot-monitor visitor cookie').digest();
    for (const key of [cookieKey, KEY]) {
      expect(pass.visitorOf(`${body}.${createHmac('sha256', key).update(body).digest('base64url')}`)).toBeNull();
    }
  });
  it('reads nobody from a value made with another key', () => {
    const other = setup(Buffer.alloc(32, 4));
    expect(setup().pass.visitorOf(other.pass.issue(VISITOR).pass)).toBeNull();
  });
  it('reads a value another instance with the same key issued: every Pod accepts the pass of the other', () => {
    expect(setup().pass.visitorOf(setup().pass.issue(VISITOR).pass)).toBe(VISITOR);
  });
  it('reads nobody from an empty, cut or oversized value, and does not throw', () => {
    const { pass } = setup();
    const issued = pass.issue(VISITOR).pass;
    for (const value of [undefined, '', 'a.b', '...', issued.split('.').slice(0, 3).join('.'), `${issued}.x`, 'x'.repeat(5000)]) {
      expect(pass.visitorOf(value), String(value).slice(0, 20)).toBeNull();
    }
  });
});
