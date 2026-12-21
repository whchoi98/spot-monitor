import { HOME_REGION } from '@spot-monitor/shared';
import type { AzForecast, ForecastSummary } from '@spot-monitor/shared';
import { describe, expect, it } from 'vitest';
import { cardTypes, defaultAz, forecastPath, forecastRegion } from './cards.js';

describe('cardTypes', () => {
  const watch = Array.from({ length: 15 }, (_, i) => `m7g.s${i + 1}`);
  const offered = (type: string): boolean => type !== 'm7g.s3' && type !== 'm7g.s9' && type !== 'x9.none';

  it('shows as many watched types as fit, counts the rest and names the ones the Region does not offer', () => {
    const out = cardTypes({ watch, offered, focus: null, shown: 12 });
    expect(out.cards).toEqual(watch.filter(offered).slice(0, 12));
    expect(out.cards).toHaveLength(12);
    expect(out.more).toBe(1);
    expect(out.missing).toEqual(['m7g.s3', 'm7g.s9']);
    expect(cardTypes({ watch, offered, focus: null, shown: 24 })).toMatchObject({ more: 0, cards: { length: 13 } });
  });
  it('puts the type the address names first, whether it is watched or not', () => {
    expect(cardTypes({ watch, offered, focus: 'g6.xlarge', shown: 12 }).cards.slice(0, 2)).toEqual(['g6.xlarge', 'm7g.s1']);
    const moved = cardTypes({ watch, offered, focus: 'm7g.s5', shown: 12 });
    expect(moved.cards.slice(0, 3)).toEqual(['m7g.s5', 'm7g.s1', 'm7g.s2']);
    expect(moved.cards.filter((type) => type === 'm7g.s5')).toHaveLength(1);
    expect(moved.more).toBe(1);
  });
  it('names a type of the address that the Region does not offer as missing', () => {
    expect(cardTypes({ watch: [], offered, focus: 'x9.none', shown: 12 })).toEqual({ cards: [], missing: ['x9.none'], more: 0 });
  });
  it('is empty without a watched type and a type in the address', () => {
    expect(cardTypes({ watch: [], offered, focus: null, shown: 12 })).toEqual({ cards: [], missing: [], more: 0 });
  });
  it('counts a type that is listed twice once', () => {
    expect(cardTypes({ watch: ['a.b', 'a.b', 'c.d'], offered: () => true, focus: null, shown: 12 }).cards).toEqual(['a.b', 'c.d']);
  });
});

describe('defaultAz', () => {
  const az = (name: string): AzForecast => ({ az: name, azId: '', last: 1, avg7: 1, historyDays: 30, horizons: [], path: [] });
  const summary = (over: Partial<ForecastSummary> = {}): ForecastSummary => ({
    type: 'g6.xlarge', region: 'us-east-1', model: 'm', generatedAt: 1, price: { azs: [az('us-east-1a'), az('us-east-1b')], lowestAz: 'us-east-1b', skipped: [] },
    score: null, scoreMissing: 'no-config', explanation: null, accuracy: { price: [], score: [] }, ...over,
  });
  const explanation = (recommendedAz: string) => ({ madeAt: 2, basedOn: 1, recommendedAz, confidence: 'low' as const, summary: { ko: '', en: '' }, rationale: { ko: '', en: '' } });

  it('is the AZ the explanation recommends when the forecast has it', () => {
    expect(defaultAz(summary({ explanation: explanation('us-east-1a') }))).toBe('us-east-1a');
  });
  it('is the AZ with the lowest 24-hour median without an explanation, or when the recommended AZ has no forecast', () => {
    expect(defaultAz(summary())).toBe('us-east-1b');
    expect(defaultAz(summary({ explanation: explanation('us-east-1f') }))).toBe('us-east-1b');
  });
  it('is nothing without a price forecast', () => {
    expect(defaultAz(summary({ price: null }))).toBeNull();
    expect(defaultAz(summary({ price: { azs: [], lowestAz: '', skipped: [{ az: 'us-east-1a', reason: 'short' }] } }))).toBeNull();
  });
});

describe('the address of a forecast', () => {
  it('names the type and the Region in one order', () => {
    expect(forecastPath('g6.xlarge', 'us-east-1')).toBe('/api/forecast?type=g6.xlarge&region=us-east-1');
  });
  it('reads the Region of the screen from the address, and the home Region for none or one it does not know', () => {
    expect(forecastRegion(new URLSearchParams('region=us-west-2'))).toBe('us-west-2');
    expect(forecastRegion(new URLSearchParams('region=zz'))).toBe(HOME_REGION);
    expect(forecastRegion(new URLSearchParams(''))).toBe(HOME_REGION);
  });
});
