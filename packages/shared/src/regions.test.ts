import { describe, expect, it } from 'vitest';
import { HOME_REGION, REGIONS, isRegion, regionByShort } from './regions.js';

describe('regions', () => {
  it('lists the four target regions in display order', () => {
    expect(REGIONS.map((r) => r.code)).toEqual(['us-east-1', 'us-west-2', 'ap-northeast-1', 'ap-northeast-2']);
    expect(HOME_REGION).toBe('ap-northeast-2');
  });
  it('recognises only listed regions', () => {
    expect(isRegion('us-west-2')).toBe(true);
    expect(isRegion('eu-west-1')).toBe(false);
  });
  it('finds a region by its short code', () => {
    expect(regionByShort('pdx')?.ko).toBe('오레곤');
    expect(regionByShort('zzz')).toBeUndefined();
  });
});
