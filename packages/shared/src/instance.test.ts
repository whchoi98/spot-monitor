import { describe, expect, it } from 'vitest';
import { isGpuType, parseType, scoreConfigIdFor, sizeRank } from './instance.js';

describe('parseType', () => {
  it('splits family and size at the last dot', () => {
    expect(parseType('m7g.2xlarge')).toEqual({ family: 'm7g', size: '2xlarge' });
    expect(parseType('u-12tb1.112xlarge')).toEqual({ family: 'u-12tb1', size: '112xlarge' });
  });
});

describe('sizeRank', () => {
  it('orders sizes from nano to metal variants', () => {
    const order = ['nano', 'micro', 'small', 'medium', 'large', 'xlarge', '2xlarge', '12xlarge', '48xlarge', 'metal', 'metal-48xl'];
    expect([...order].reverse().sort((a, b) => sizeRank(a) - sizeRank(b))).toEqual(order);
  });
});

describe('isGpuType', () => {
  it('treats P and G families as GPU types even without GpuInfo', () => {
    expect(isGpuType({ family: 'g6e', gpu: null })).toBe(true);
    expect(isGpuType({ family: 'p5', gpu: null })).toBe(true);
  });
  it('does not match families that only start with the letter', () => {
    expect(isGpuType({ family: 'gr6', gpu: null })).toBe(false);
    expect(isGpuType({ family: 'm7g', gpu: null })).toBe(false);
  });
  it('treats any type with GpuInfo as a GPU type', () => {
    const gpu = { name: 'T4', maker: 'NVIDIA', count: 1, memMiBEach: 15360, memMiBTotal: 15360 };
    expect(isGpuType({ family: 'gr6', gpu })).toBe(true);
  });
});

describe('scoreConfigIdFor', () => {
  it('uses one configuration per GPU type and one per general family', () => {
    expect(scoreConfigIdFor({ type: 'g6e.4xlarge', family: 'g6e', gpu: null })).toBe('t:g6e.4xlarge');
    expect(scoreConfigIdFor({ type: 'm7g.large', family: 'm7g', gpu: null })).toBe('f:m7g');
  });
});
