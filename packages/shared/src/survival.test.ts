import { describe, expect, it } from 'vitest';
import { SURVIVAL_HOURS, survivalRange, survivalText } from './survival.js';

describe('survivalRange', () => {
  it('turns the monthly interruption band into a range of probabilities for the hours asked', () => {
    const day = survivalRange(1, 24);
    expect(day?.max).toBeCloseTo(0.95 ** (24 / 720), 10);
    expect(day?.min).toBeCloseTo(0.9 ** (24 / 720), 10);
  });
  it('covers a whole month with the band itself', () => {
    expect(survivalRange(0, 720)).toEqual({ min: 0.95, max: 1 });
    const worst = survivalRange(4, 720);
    expect(worst?.max).toBeCloseTo(0.8, 10);
    expect(worst?.min).toBe(0);
  });
  it('has no answer without a band', () => {
    for (const band of [null, 5, -1, Number.NaN, 1.5]) expect(survivalRange(band, 24)).toBeNull();
    for (const hours of [0, -1, Number.NaN]) expect(survivalRange(0, hours)).toBeNull();
  });
});

describe('survivalText', () => {
  it('reads 24 hours with one decimal', () => {
    expect(survivalText(0, 24)).toEqual({ kind: 'atLeast', a: '99.8' });
    expect(survivalText(1, 24)).toEqual({ kind: 'between', a: '99.6', b: '99.8' });
    expect(survivalText(2, 24)).toEqual({ kind: 'between', a: '99.5', b: '99.6' });
    expect(survivalText(3, 24)).toEqual({ kind: 'between', a: '99.3', b: '99.5' });
    expect(survivalText(4, 24)).toEqual({ kind: 'atMost', a: '99.3' });
  });
  it('reads a month', () => {
    expect(survivalText(0, 720)).toEqual({ kind: 'atLeast', a: '95.0' });
    expect(survivalText(1, 720)).toEqual({ kind: 'between', a: '90.0', b: '95.0' });
    expect(survivalText(4, 720)).toEqual({ kind: 'atMost', a: '80.0' });
  });
  it('reads less than a day with two decimals', () => {
    expect(survivalText(0, 1)).toEqual({ kind: 'atLeast', a: '99.99' });
    expect(survivalText(4, 6)).toEqual({ kind: 'atMost', a: '99.82' });
  });
  it('never claims more than the formula gives: "at least" rounds down and "at most" rounds up', () => {
    // 0.95 ** (72 / 720) = 0.99488...: 99.4, not 99.5
    expect(survivalText(0, 72)).toEqual({ kind: 'atLeast', a: '99.4' });
    // 0.8 ** (72 / 720) = 0.97793...: 97.8
    expect(survivalText(4, 72)).toEqual({ kind: 'atMost', a: '97.8' });
  });
  it('has no text without a band', () => {
    expect(survivalText(null, 24)).toBeNull();
  });
  it('offers the hours of the design', () => {
    expect(SURVIVAL_HOURS).toEqual([1, 6, 24, 72, 168, 720]);
  });
});
