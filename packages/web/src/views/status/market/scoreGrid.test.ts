import type { GpuSpec, ScoreConfigInfo } from '@spot-monitor/shared';
import { describe, expect, it } from 'vitest';
import { activeConfig, catalogOf, L40S, snapshotOf, spec, typeStatus } from '../../../testing/status.js';
import { scoreGrid, unscoredGpuModels } from './scoreGrid.js';

const A10G: GpuSpec = { name: 'A10G', maker: 'NVIDIA', count: 1, memMiBEach: 23028, memMiBTotal: 23028 };
const CATALOG = catalogOf([spec('g6e.xlarge', 4, 32, L40S), spec('g6e.2xlarge', 8, 64, L40S), spec('g5.xlarge', 4, 16, A10G), spec('m7g.large', 2, 8)]);
const CODES = ['us-east-1', 'us-west-2', 'ap-northeast-1', 'ap-northeast-2'];
const scored = (type: string, score: number | null) => typeStatus(type, [], { scoreConfigId: type, score, scoreAt: 1 });
const configs = (...types: string[]): Record<string, ScoreConfigInfo> => Object.fromEntries(types.map((type) => [type, activeConfig('type', [type])]));

describe('scoreGrid', () => {
  it('takes the highest score of the types of a GPU model in a region', () => {
    const snapshots = { 'us-east-1': snapshotOf('us-east-1', [scored('g6e.xlarge', 4), scored('g6e.2xlarge', 7)], configs('g6e.xlarge', 'g6e.2xlarge')) };
    expect(scoreGrid(snapshots, CATALOG, CODES)).toEqual([{ gpu: 'L40S', region: 'IAD', score: 7, types: ['g6e.2xlarge'] }]);
  });
  it('names the types that hold the score of the cell, and no type with a lower one', () => {
    const snapshots = { 'us-east-1': snapshotOf('us-east-1', [scored('g6e.xlarge', 7), scored('g6e.2xlarge', 7), scored('g5.xlarge', 2)], configs('g6e.xlarge', 'g6e.2xlarge', 'g5.xlarge')) };
    expect(scoreGrid(snapshots, CATALOG, CODES)).toEqual([
      { gpu: 'L40S', region: 'IAD', score: 7, types: ['g6e.2xlarge', 'g6e.xlarge'] },
      { gpu: 'A10G', region: 'IAD', score: 2, types: ['g5.xlarge'] },
    ]);
  });
  it('has no cell for a region without a collected score, and skips a region without a snapshot', () => {
    const snapshots = {
      'us-east-1': snapshotOf('us-east-1', [scored('g5.xlarge', 6)], configs('g5.xlarge')),
      // the request waits for its turn, and a score without a request is not a collected one
      'us-west-2': snapshotOf('us-west-2', [scored('g5.xlarge', 9), scored('g6e.xlarge', 3)], { 'g5.xlarge': { kind: 'type', types: ['g5.xlarge'], state: 'pending', reason: null } }),
      'ap-northeast-1': snapshotOf('ap-northeast-1', [scored('g5.xlarge', null)], configs('g5.xlarge')),
      'ap-northeast-2': undefined,
    };
    expect(scoreGrid(snapshots, CATALOG, CODES)).toEqual([{ gpu: 'A10G', region: 'IAD', score: 6, types: ['g5.xlarge'] }]);
  });
  it('leaves out types without a GPU and regions that are not asked for', () => {
    const snapshots = {
      'us-east-1': snapshotOf('us-east-1', [scored('m7g.large', 9), scored('g5.xlarge', 5)], configs('m7g.large', 'g5.xlarge')),
      'us-west-2': snapshotOf('us-west-2', [scored('g5.xlarge', 8)], configs('g5.xlarge')),
    };
    expect(scoreGrid(snapshots, CATALOG, ['us-east-1'])).toEqual([{ gpu: 'A10G', region: 'IAD', score: 5, types: ['g5.xlarge'] }]);
  });
  it('orders the GPU models by their best score, then by name, and the regions as asked', () => {
    const snapshots = {
      'us-east-1': snapshotOf('us-east-1', [scored('g5.xlarge', 3), scored('g6e.xlarge', 8)], configs('g5.xlarge', 'g6e.xlarge')),
      'ap-northeast-2': snapshotOf('ap-northeast-2', [scored('g5.xlarge', 8), scored('g6e.xlarge', 2)], configs('g5.xlarge', 'g6e.xlarge')),
    };
    expect(scoreGrid(snapshots, CATALOG, CODES).map((cell) => `${cell.gpu} ${cell.region} ${cell.score}`)).toEqual(['A10G IAD 3', 'A10G ICN 8', 'L40S IAD 8', 'L40S ICN 2']);
  });
  it('is empty without a snapshot', () => {
    expect(scoreGrid({}, CATALOG, CODES)).toEqual([]);
  });
});

describe('unscoredGpuModels', () => {
  it('names the GPU models of the regions that have no collected score in any of them, by name', () => {
    const snapshots = {
      'us-east-1': snapshotOf('us-east-1', [scored('g6e.xlarge', 7), scored('g5.xlarge', null), scored('m7g.large', 9)], configs('g6e.xlarge', 'g5.xlarge', 'm7g.large')),
      // the request waits for its turn: not a collected score
      'us-west-2': snapshotOf('us-west-2', [scored('g5.xlarge', 9)], { 'g5.xlarge': { kind: 'type', types: ['g5.xlarge'], state: 'pending', reason: null } }),
      'ap-northeast-2': undefined,
    };
    expect(unscoredGpuModels(snapshots, CATALOG, CODES)).toEqual(['A10G']);
  });
  it('does not name a model that has a score in one of the regions, or one of a region that is not asked for', () => {
    const snapshots = {
      'us-east-1': snapshotOf('us-east-1', [scored('g5.xlarge', null), scored('g6e.xlarge', 4)], configs('g5.xlarge', 'g6e.xlarge')),
      'us-west-2': snapshotOf('us-west-2', [scored('g5.xlarge', 6)], configs('g5.xlarge')),
    };
    expect(unscoredGpuModels(snapshots, CATALOG, CODES)).toEqual([]);
    expect(unscoredGpuModels(snapshots, CATALOG, ['us-east-1'])).toEqual(['A10G']);
    expect(unscoredGpuModels({}, CATALOG, CODES)).toEqual([]);
  });
});
