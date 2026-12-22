import { describe, expect, it } from 'vitest';
import { en, ko, translate, type MessageKey } from './index.js';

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
  it('calls the placement score by one name in Korean: the name of the AWS feature, or 점수 for short', () => {
    for (const [key, text] of Object.entries(ko)) expect(text, key).not.toMatch(/확보 점수|배치 점수|플레이스먼트/);
    expect(ko['chart.scores.title']).toBe('GPU 모델별 placement score');
    expect(ko['find.col.score']).toBe('점수');
    expect(ko['chat.example.2']).toContain('placement score');
  });
  it('tells a browser without the visitor cookie to allow cookies, and names the cookie where the count is explained', () => {
    for (const key of ['chat.error.no-visitor', 'forecast.refused.pass'] as const) {
      expect(ko[key], key).toContain('쿠키를 허용');
      expect(en[key], key).toMatch(/[Aa]llow cookies/);
    }
    expect(ko['visitors.basis.cookie']).toContain('sm_visitor');
    expect(en['visitors.basis.cookie']).toContain('sm_visitor');
  });
  it('says that the backtest samples of a horizon come from one forecast time', () => {
    expect(ko['forecast.accuracy.backtest']).toBe('{horizon}: 백테스트 표본 {n}개 포함(한 예측 시점 기준)');
    expect(en['forecast.accuracy.backtest']).toBe('{horizon}: includes {n} backtest samples (from one forecast time)');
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
  it('returns the key itself when it has no text, with values or without', () => {
    // a code the server learned after this screen was loaded
    const unknown = 'forecast.refused.limit-of-tomorrow' as MessageKey;
    expect(translate('ko', unknown, { limit: '300' })).toBe('forecast.refused.limit-of-tomorrow');
    expect(translate('en', unknown)).toBe('forecast.refused.limit-of-tomorrow');
    // a name of Object.prototype is not a text
    expect(translate('ko', 'constructor' as MessageKey, { n: 1 })).toBe('constructor');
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
