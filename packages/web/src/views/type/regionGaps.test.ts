import { describe, expect, it } from 'vitest';
import { az, snapshotOf, typeStatus } from '../../testing/status.js';
import { regionGaps } from './regionGaps.js';

const quote = (code: string, spot: number | null, od: number | null) => snapshotOf(code, [typeStatus('g6.xlarge', [az(`${code}a`, spot), az(`${code}b`, spot == null ? null : spot + 0.1)], { od })]);

describe('regionGaps', () => {
  it('lists the cheapest Spot price and the On-Demand price of every region, in the order of the regions', () => {
    const snapshots = { 'ap-northeast-2': quote('ap-northeast-2', 0.4, 0.99), 'us-east-1': quote('us-east-1', 0.3, 0.8) };
    expect(regionGaps('g6.xlarge', snapshots)).toEqual({
      rows: [
        { region: 'IAD', spot: 0.3, od: 0.8 },
        { region: 'ICN', spot: 0.4, od: 0.99 },
      ],
      left: 0,
    });
  });
  it('leaves out a region without one of the two prices and counts it', () => {
    const snapshots = {
      'us-east-1': quote('us-east-1', 0.3, null),
      'us-west-2': quote('us-west-2', null, 0.8),
      'ap-northeast-1': quote('ap-northeast-1', 0.5, 0),
      'ap-northeast-2': quote('ap-northeast-2', 0.4, 0.99),
    };
    expect(regionGaps('g6.xlarge', snapshots)).toEqual({ rows: [{ region: 'ICN', spot: 0.4, od: 0.99 }], left: 3 });
  });
  it('does not count a region that does not offer the type', () => {
    const snapshots = { 'us-east-1': quote('us-east-1', 0.3, 0.8), 'us-west-2': snapshotOf('us-west-2', [typeStatus('m7g.large', [az('us-west-2a', 0.1)])]) };
    expect(regionGaps('g6.xlarge', snapshots)).toEqual({ rows: [{ region: 'IAD', spot: 0.3, od: 0.8 }], left: 0 });
  });
  it('does not count a region whose snapshot is not there', () => {
    expect(regionGaps('g6.xlarge', { 'us-east-1': undefined })).toEqual({ rows: [], left: 0 });
    expect(regionGaps('g6.xlarge', {})).toEqual({ rows: [], left: 0 });
  });
});
