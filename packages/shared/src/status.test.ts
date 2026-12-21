import { describe, expect, it } from 'vitest';
import { savingsPct, summarize } from './status.js';
import type { AzStatus, ScoreConfigInfo, TypeStatus } from './types.js';

const az = (name: string, spot: number | null, score: number | null): AzStatus => ({
  az: `r-${name}`, azId: `id-${name}`, spot, spotAt: spot === null ? null : 1000, score, scoreAt: score === null ? null : 2000,
});
const active: ScoreConfigInfo = { kind: 'type', types: ['g6e.4xlarge'], state: 'active', reason: null };
const base: TypeStatus = {
  type: 'g6e.4xlarge', od: 3.0, interruption: 2, scoreConfigId: 't:g6e.4xlarge',
  azs: [az('a', 1.5, 3), az('b', 1.2, 9), az('c', null, null)],
};

describe('savingsPct', () => {
  it('rounds the discount from On-Demand', () => {
    expect(savingsPct(0.077, 0.028)).toBe(64);
    expect(savingsPct(1, 1.05)).toBe(-5);
  });
  it('returns null when a price is missing or On-Demand is zero', () => {
    expect(savingsPct(null, 0.028)).toBeNull();
    expect(savingsPct(0.077, null)).toBeNull();
    expect(savingsPct(0, 0.028)).toBeNull();
  });
});

describe('summarize', () => {
  it('takes the cheapest AZ and the score of the region', () => {
    const s = summarize({ ...base, score: 6, scoreAt: 2500 }, { 't:g6e.4xlarge': active });
    expect(s).toMatchObject({
      minSpot: 1.2, minAz: 'r-b', minAzId: 'id-b', minSpotAt: 1000, savingsPct: 60,
      score: 6, scoreAt: 2500, scoreKind: 'type', scoreState: 'active', scoreReason: null, interruption: 2,
    });
  });
  it('has no score when the region score is missing, whatever the AZs hold', () => {
    const s = summarize({ ...base, score: null, scoreAt: null }, { 't:g6e.4xlarge': active });
    expect(s).toMatchObject({ score: null, scoreAt: null, scoreState: 'active' });
  });
  it('takes the highest AZ score from a snapshot written before the region score existed', () => {
    const s = summarize(base, { 't:g6e.4xlarge': active });
    expect(s).toMatchObject({ score: 9, scoreAt: 2000, scoreKind: 'type', scoreState: 'active' });
  });
  it('returns nulls, never zero or NaN, when no AZ has a price', () => {
    const s = summarize({ ...base, azs: [az('a', null, 4), az('b', null, null)] }, { 't:g6e.4xlarge': active });
    expect(s.minSpot).toBeNull();
    expect(s.minAz).toBeNull();
    expect(s.minAzId).toBeNull();
    expect(s.savingsPct).toBeNull();
    expect(s.score).toBe(4);
  });
  it('returns a null discount when On-Demand is missing', () => {
    expect(summarize({ ...base, od: null }, { 't:g6e.4xlarge': active }).savingsPct).toBeNull();
  });
  it('has no score fields when the type has no score configuration', () => {
    const s = summarize({ ...base, scoreConfigId: null }, {});
    expect(s).toMatchObject({ score: null, scoreAt: null, scoreKind: null, scoreState: null, scoreReason: null, scoreBasis: [] });
  });
  it('treats a configuration missing from the map like no configuration', () => {
    expect(summarize(base, {}).scoreState).toBeNull();
  });
  it('reports a skipped configuration with its reason and no score', () => {
    const skipped: ScoreConfigInfo = { kind: 'type', types: ['g6e.4xlarge'], state: 'skipped', reason: 'limit' };
    const s = summarize(base, { 't:g6e.4xlarge': skipped });
    expect(s).toMatchObject({ score: null, scoreState: 'skipped', scoreReason: 'limit' });
    expect(summarize({ ...base, score: 6, scoreAt: 2500 }, { 't:g6e.4xlarge': skipped }).score).toBeNull();
  });
  it('lists the sizes a family score is based on', () => {
    const family: ScoreConfigInfo = { kind: 'family', types: ['m7g.large', 'm7g.xlarge', 'm7g.2xlarge'], state: 'active', reason: null };
    const s = summarize({ ...base, type: 'm7g.large', scoreConfigId: 'f:m7g' }, { 'f:m7g': family });
    expect(s.scoreKind).toBe('family');
    expect(s.scoreBasis).toEqual(['m7g.large', 'm7g.xlarge', 'm7g.2xlarge']);
  });
});

describe('summarize: price change', () => {
  const withPast = (name: string, spot: number | null, spot1d: number | null | undefined, spot7d: number | null | undefined): AzStatus => ({
    ...az(name, spot, null), spot1d, spot7d,
  });

  it('compares the cheapest AZ now with the cheapest AZ then, which may be another AZ', () => {
    const t: TypeStatus = { ...base, azs: [withPast('a', 0.03, 0.02, 0.04), withPast('b', 0.05, 0.01, null)], trend: [null, 0.04, 0.03] };
    const s = summarize(t, {});
    expect(s).toMatchObject({ minSpot: 0.03, minSpot1d: 0.01, minSpot7d: 0.04, change1dPct: 200, change7dPct: -25 });
    expect(s.trend).toEqual([null, 0.04, 0.03]);
  });
  it('leaves an AZ without an earlier price out of the earlier minimum', () => {
    const t: TypeStatus = { ...base, azs: [withPast('a', 0.03, null, undefined), withPast('b', 0.05, 0.04, 0.05)] };
    expect(summarize(t, {})).toMatchObject({ minSpot1d: 0.04, change1dPct: -25, minSpot7d: 0.05, change7dPct: -40 });
  });
  it('has no change, never zero, for a snapshot written before the fields existed', () => {
    const s = summarize(base, {});
    expect(s).toMatchObject({ minSpot1d: null, minSpot7d: null, change1dPct: null, change7dPct: null });
    expect(s.trend).toEqual([]);
  });
  it('has no change when no AZ has a price now', () => {
    const t: TypeStatus = { ...base, azs: [withPast('a', null, 0.02, 0.02)] };
    expect(summarize(t, {})).toMatchObject({ minSpot: null, minSpot1d: 0.02, change1dPct: null, change7dPct: null });
  });
});
