import { describe, expect, it } from 'vitest';
import { en, ko, translate } from './index.js';

describe('messages', () => {
  it('has the same keys in both languages', () => {
    expect(Object.keys(en).sort()).toEqual(Object.keys(ko).sort());
  });
  it('has no Hangul and no em dash in English', () => {
    for (const v of Object.values(en)) {
      expect(v).not.toMatch(/[\u3131-\uD79D]/);
      expect(v).not.toMatch(/—/);
    }
  });
  it('keeps the wording rules in Korean', () => {
    for (const v of Object.values(ko)) expect(v).not.toMatch(/가중치|실측|프런트엔드|오리건|—|·|→/);
  });
  it('says which values are for the whole region and not for one AZ', () => {
    for (const key of ['note.interruption', 'find.note.survival', 'find.note.az'] as const) {
      expect(ko[key]).toContain('리전 전체');
      expect(en[key]).toContain('whole region');
    }
  });
  it('has no empty message', () => {
    for (const v of [...Object.values(ko), ...Object.values(en)]) expect(v.trim().length).toBeGreaterThan(0);
  });
  it('uses the same placeholders in both languages', () => {
    const names = (text: string) => [...text.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort();
    for (const key of Object.keys(ko) as Array<keyof typeof ko>) expect(names(en[key]), key).toEqual(names(ko[key]));
  });
});

describe('translate', () => {
  it('replaces the named values', () => {
    expect(translate('ko', 'status.familyScore', { first: 'medium', last: 'xlarge' })).toBe('계열 점수(medium~xlarge 기준)');
    expect(translate('en', 'status.familyScore', { first: 'medium', last: 'xlarge' })).toBe('Family score (medium to xlarge)');
    expect(translate('ko', 'offline.banner', { time: '10:20' })).toBe('오프라인, 마지막 수집 시각 10:20');
    expect(translate('en', 'search.resultCount', { n: 12 })).toBe('Instance types found: 12');
  });
  it('returns the fixed texts of the status screen', () => {
    expect(translate('ko', 'status.scorePending')).toBe('수집 대기');
    expect(translate('ko', 'status.scoreNotCollected')).toBe('점수 수집 안 함');
  });
  it('leaves a placeholder without a value visible', () => {
    expect(translate('ko', 'offline.banner')).toBe('오프라인, 마지막 수집 시각 {time}');
    expect(translate('ko', 'offline.banner', { constructor: 'x' })).toBe('오프라인, 마지막 수집 시각 {time}');
  });
});

describe('forecast messages', () => {
  const keys = (Object.keys(ko) as Array<keyof typeof ko>).filter((key) => key.startsWith('forecast.'));

  it('never promise anything', () => {
    expect(keys.length).toBeGreaterThan(40);
    for (const key of keys) {
      expect(ko[key], key).not.toMatch(/보장|확실|반드시/);
      expect(en[key], key).not.toMatch(/guarantee|certain|definitely/i);
    }
  });
  it('call a forecast value, a direction, an explanation and an advice an estimate', () => {
    const named = ['forecast.lead', 'forecast.allEstimates', 'forecast.price', 'forecast.score', 'forecast.p50', 'forecast.dir.up', 'forecast.dir.flat', 'forecast.dir.down', 'forecast.explain', 'forecast.explain.advice', 'forecast.chart.price', 'forecast.chart.score'] as const;
    for (const key of named) {
      expect(ko[key], key).toContain('추정');
      expect(en[key], key).toMatch(/estimate/i);
    }
  });
  it('name the screen in the navigation', () => {
    expect(ko['nav.forecast']).toBe('예측');
    expect(en['nav.forecast']).toBe('Forecast');
  });
});
