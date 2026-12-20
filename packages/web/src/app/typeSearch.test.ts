import { describe, expect, it } from 'vitest';
import { searchTypes } from './typeSearch.js';

const TYPES = ['p5.48xlarge', 'm7gd.large', 'm7g.2xlarge', 'g6e.4xlarge', 'c6g.large', 'm7g.large', 'g6.xlarge', 'm7g.xlarge', 'g6e.xlarge', 'im4gn.large', 'g6e.metal'];

describe('searchTypes', () => {
  it('finds nothing for an empty query', () => {
    expect(searchTypes(TYPES, '  ', 10)).toEqual({ matches: [], total: 0 });
  });
  it('lists the types that start with the query, by family and then by size', () => {
    expect(searchTypes(TYPES, 'm7g', 10).matches).toEqual(['m7g.large', 'm7g.xlarge', 'm7g.2xlarge', 'm7gd.large']);
    expect(searchTypes(TYPES, 'g6', 10).matches).toEqual(['g6.xlarge', 'g6e.xlarge', 'g6e.4xlarge', 'g6e.metal']);
  });
  it('ignores case, spaces and a missing dot', () => {
    expect(searchTypes(TYPES, ' G6E.4X ', 10).matches).toEqual(['g6e.4xlarge']);
    expect(searchTypes(TYPES, 'g6e4x', 10).matches).toEqual(['g6e.4xlarge']);
    expect(searchTypes(TYPES, 'g6e 4xlarge', 10).matches).toEqual(['g6e.4xlarge']);
  });
  it('puts an exact name first, then names that start with the query, then names that contain it', () => {
    expect(searchTypes(['g6e.xlarge', 'g6.xlarge', 'ag6.xlarge'], 'g6.xlarge', 10).matches).toEqual(['g6.xlarge', 'ag6.xlarge']);
    expect(searchTypes(TYPES, 'g', 10).matches.slice(0, 4)).toEqual(['g6.xlarge', 'g6e.xlarge', 'g6e.4xlarge', 'g6e.metal']);
    expect(searchTypes(TYPES, '6g', 10).matches).toEqual(['c6g.large']);
  });
  it('returns at most the limit and reports how many matched', () => {
    const found = searchTypes(TYPES, 'large', 3);
    expect(found.matches).toHaveLength(3);
    expect(found.total).toBe(10);
  });
  it('orders families with numbers by their value', () => {
    expect(searchTypes(['c10g.large', 'c6g.large', 'c7g.large'], 'c', 10).matches).toEqual(['c6g.large', 'c7g.large', 'c10g.large']);
  });
});
