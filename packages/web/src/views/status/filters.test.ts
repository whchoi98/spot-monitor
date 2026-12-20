import { REGIONS } from '@spot-monitor/shared';
import { describe, expect, it } from 'vitest';
import { COMPARE_COLUMNS, DEFAULT_FILTERS, filtersToQuery, firstDir, parseFilters, REGION_COLUMNS, regionCodes, sortKeys, type Filters } from './filters.js';

const ALL = REGIONS.map((r) => r.code);
const [first, second] = REGIONS as [(typeof REGIONS)[number], (typeof REGIONS)[number]];

/** What the address holds after setQuery(filtersToQuery(f)): only the values that are not null. */
function toParams(f: Filters): URLSearchParams {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(filtersToQuery(f))) if (value != null) params.set(key, value);
  return params;
}

describe('DEFAULT_FILTERS', () => {
  it('shows general types of the first region by type name, with the change over 24 hours', () => {
    expect(DEFAULT_FILTERS).toMatchObject({ mode: 'general', region: first.short, chg: '1d', watch: false, sort: 'type', dir: 'asc', open: null, q: '', family: '', minScore: null });
    expect('regions' in DEFAULT_FILTERS).toBe(false);
    expect(DEFAULT_FILTERS.vcpu).toEqual([null, null]);
    expect(DEFAULT_FILTERS.memGiB).toEqual([null, null]);
  });
});

describe('filtersToQuery', () => {
  it('writes nothing for the defaults', () => {
    const query = filtersToQuery(DEFAULT_FILTERS);
    expect(Object.keys(query).sort()).toEqual(['chg', 'dir', 'family', 'mem', 'mode', 'open', 'q', 'region', 'score', 'sort', 'vcpu', 'watch']);
    expect(Object.values(query).every((v) => v === null)).toBe(true);
  });
  it('writes the region as its short code, the period, the watchlist switch and ranges as min-max', () => {
    const query = filtersToQuery({ ...DEFAULT_FILTERS, region: second.short, chg: '7d', watch: true, vcpu: [2, null], memGiB: [null, 0.5] });
    expect(query).toMatchObject({ region: second.short, chg: '7d', watch: '1', vcpu: '2-', mem: '-0.5' });
    expect(filtersToQuery({ ...DEFAULT_FILTERS, region: 'all' })['region']).toBe('all');
  });
});

describe('parseFilters', () => {
  it('gives the defaults for an empty address', () => {
    expect(parseFilters(new URLSearchParams())).toEqual(DEFAULT_FILTERS);
  });
  it('reads back every value that filtersToQuery wrote', () => {
    const full: Filters = {
      mode: 'gpu',
      region: second.short,
      chg: '7d',
      watch: true,
      family: 'g6e',
      vcpu: [4, 64],
      memGiB: [16, null],
      minScore: 7,
      q: 'g6e.4x',
      sort: `${second.short}.change`,
      dir: 'desc',
      open: 'g6e.4xlarge',
    };
    expect(parseFilters(toParams(full))).toEqual(full);
    expect(parseFilters(toParams({ ...full, vcpu: [null, 8], memGiB: [0.5, 2] }))).toMatchObject({ vcpu: [null, 8], memGiB: [0.5, 2] });
    expect(parseFilters(toParams({ ...full, region: 'all' })).region).toBe('all');
  });
  it('falls back to the default of each field that is not valid, without throwing', () => {
    const parsed = parseFilters(new URLSearchParams('region=zzz&chg=30d&watch=yes&vcpu=a-b&mem=-&score=99&sort=zzz&dir=up&mode=x&open=../etc&family=M7%20G!'));
    expect(parsed).toEqual(DEFAULT_FILTERS);
  });
  it('reads the region as a short code or as the comparison of all, and nothing else', () => {
    expect(parseFilters(new URLSearchParams(`region=${second.short}`)).region).toBe(second.short);
    expect(parseFilters(new URLSearchParams('region=all')).region).toBe('all');
    expect(parseFilters(new URLSearchParams(`region=${second.code}`)).region).toBe(first.short);
    expect(parseFilters(new URLSearchParams(`region=${second.short.toUpperCase()}`)).region).toBe(first.short);
  });
  it('ignores the list of regions an address of the earlier version carries', () => {
    expect(parseFilters(new URLSearchParams(`regions=${second.short},${first.short}`)).region).toBe(first.short);
  });
  it('turns the watchlist switch on for 1 only and reads 7d as the only other period', () => {
    expect(parseFilters(new URLSearchParams('watch=1')).watch).toBe(true);
    expect(parseFilters(new URLSearchParams('watch=true')).watch).toBe(false);
    expect(parseFilters(new URLSearchParams('chg=7d')).chg).toBe('7d');
    expect(parseFilters(new URLSearchParams('chg=1d')).chg).toBe('1d');
  });
  it('refuses a range that is negative, reversed or not a number', () => {
    expect(parseFilters(new URLSearchParams('vcpu=8-2')).vcpu).toEqual([null, null]);
    expect(parseFilters(new URLSearchParams('vcpu=-4-8')).vcpu).toEqual([null, null]);
    expect(parseFilters(new URLSearchParams('mem=1e3-')).memGiB).toEqual([null, null]);
    expect(parseFilters(new URLSearchParams('vcpu=2')).vcpu).toEqual([null, null]);
    expect(parseFilters(new URLSearchParams('vcpu=4-4')).vcpu).toEqual([4, 4]);
  });
  it('takes a score from 1 to 10 only', () => {
    expect(parseFilters(new URLSearchParams('score=1')).minScore).toBe(1);
    expect(parseFilters(new URLSearchParams('score=10')).minScore).toBe(10);
    expect(parseFilters(new URLSearchParams('score=0')).minScore).toBeNull();
    expect(parseFilters(new URLSearchParams('score=7.5')).minScore).toBeNull();
  });
  it('trims the name search and lowers the case of family and name', () => {
    expect(parseFilters(new URLSearchParams('q=%20G6E.4X%20&family=M7G'))).toMatchObject({ q: 'g6e.4x', family: 'm7g' });
  });
});

describe('sortKeys', () => {
  it('lists the columns of the specification and five columns per region', () => {
    expect(sortKeys()).toEqual(
      expect.arrayContaining(['type', 'vcpu', 'mem', 'gpu', `${first.short}.spot`, `${first.short}.change`, `${first.short}.savings`, `${first.short}.score`, `${first.short}.interruption`]),
    );
    expect(sortKeys()).toHaveLength(4 + 5 * REGIONS.length);
  });
});

describe('columns of a region', () => {
  it('has the change right after the price, and fewer columns where the regions stand side by side', () => {
    expect([...REGION_COLUMNS]).toEqual(['spot', 'change', 'savings', 'score', 'interruption']);
    expect([...COMPARE_COLUMNS]).toEqual(['spot', 'change', 'score']);
  });
  it('starts a sort by change, savings or score with the largest first and any other with the smallest', () => {
    expect(firstDir(`${first.short}.change`)).toBe('desc');
    expect(firstDir(`${first.short}.savings`)).toBe('desc');
    expect(firstDir(`${first.short}.score`)).toBe('desc');
    expect(firstDir(`${first.short}.spot`)).toBe('asc');
    expect(firstDir('type')).toBe('asc');
  });
});

describe('regionCodes', () => {
  it('gives the code of the one region, or every code for the comparison', () => {
    expect(regionCodes(second.short)).toEqual([second.code]);
    expect(regionCodes('all')).toEqual(ALL);
    expect(regionCodes('zzz')).toEqual([first.code]);
  });
});
