import { describe, expect, it } from 'vitest';
import { generationOf, isGpuType, isOldGeneration, parseType, scoreConfigIdFor, sizeRank } from './instance.js';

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

describe('generationOf', () => {
  it('reads the first number of the family name', () => {
    expect(generationOf('m7g')).toBe(7);
    expect(generationOf('g4dn')).toBe(4);
    expect(generationOf('p6-b200')).toBe(6);
    expect(generationOf('c7i-flex')).toBe(7);
    expect(generationOf('x2iedn')).toBe(2);
    expect(generationOf('hpc7g')).toBe(7);
    expect(generationOf('m10g')).toBe(10);
  });
  it('gives null for a name without a number after its letters', () => {
    expect(generationOf('u-6tb1')).toBeNull();
    expect(generationOf('')).toBeNull();
    expect(generationOf('7x')).toBeNull();
  });
});

describe('isOldGeneration', () => {
  it('counts GPU types of the G family up to generation 4 as old', () => {
    expect(isOldGeneration('g4dn', true)).toBe(true);
    expect(isOldGeneration('g4ad', true)).toBe(true);
    expect(isOldGeneration('g3s', true)).toBe(true);
    expect(isOldGeneration('g5', true)).toBe(false);
    expect(isOldGeneration('g5g', true)).toBe(false);
    expect(isOldGeneration('gr6', true)).toBe(false);
  });
  it('keeps the other GPU families whatever their generation: only G4 and older were named', () => {
    expect(isOldGeneration('p4d', true)).toBe(false);
    expect(isOldGeneration('p4de', true)).toBe(false);
    expect(isOldGeneration('p3dn', true)).toBe(false);
    expect(isOldGeneration('dl1', true)).toBe(false);
    expect(isOldGeneration('p5en', true)).toBe(false);
  });
  it('counts general families up to generation 5 as old', () => {
    expect(isOldGeneration('m5', false)).toBe(true);
    expect(isOldGeneration('c5n', false)).toBe(true);
    expect(isOldGeneration('t4g', false)).toBe(true);
    expect(isOldGeneration('x2iedn', false)).toBe(true);
    expect(isOldGeneration('m6i', false)).toBe(false);
    expect(isOldGeneration('c8g', false)).toBe(false);
  });
  it('keeps a family whose generation cannot be read', () => {
    expect(isOldGeneration('u-6tb1', false)).toBe(false);
  });
});
