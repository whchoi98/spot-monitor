import { DEFAULT_FIND, translate, type ChatRef, type FindFilters } from '@spot-monitor/shared';
import { describe, expect, it } from 'vitest';
import { parseFind } from '../find/finder.js';
import { forecastRegion } from '../forecast/cards.js';
import { parseGpu } from '../gpu/gpuState.js';
import { isChatRef, refHref, refLabel } from './chatRefs.js';

const queryOf = (href: string | null): URLSearchParams => new URLSearchParams((href ?? '').split('?')[1] ?? '');
const find = (filters: Partial<FindFilters>): ChatRef => ({ kind: 'find', filters: { ...DEFAULT_FIND, ...filters } });
const gpu = (over: Partial<Extract<ChatRef, { kind: 'gpu' }>> = {}): ChatRef => ({ kind: 'gpu', model: 'Qwen/Qwen2.5-7B-Instruct', variant: 'q4_k_m', context: 32_768, concurrency: 4, region: 'icn', ...over });

describe('refHref', () => {
  it('opens the finder with the conditions and the selected rows of a search', () => {
    const filters: FindFilters = { ...DEFAULT_FIND, mode: 'gpu', vcpu: [4, null], memGiB: [16, 64], gpuMemGiB: 24, arch: 'x86_64', regions: ['icn'], maxBand: 1, minScore: 7, sort: 'score', sel: ['g6.xlarge@icn', 'g5.xlarge@icn'] };
    const href = refHref({ kind: 'find', filters });
    expect(href?.startsWith('/find?')).toBe(true);
    expect(parseFind(queryOf(href))).toEqual(filters);
  });
  it('opens the finder without a query for a search without conditions', () => {
    expect(refHref(find({}))).toBe('/find');
    expect(refHref(find({ sel: ['m7g.large@icn'] }))).toBe('/find?sel=m7g.large%40icn');
  });
  it('selects 20 rows at most', () => {
    const sel = Array.from({ length: 21 }, (_, i) => `m7g.s${i + 1}@icn`);
    expect(parseFind(queryOf(refHref(find({ sel })))).sel).toEqual(sel.slice(0, 20));
  });
  it('writes only what the finder reads back: a value it does not know is the default', () => {
    const href = refHref(find({ regions: ['icn', 'zz'], sort: 'sideways' as FindFilters['sort'], sel: ['../x@icn', 'm7g.large@zz', 'm7g.large@icn'], minScore: 99 }));
    expect(parseFind(queryOf(href))).toEqual({ ...DEFAULT_FIND, regions: ['icn'], sel: ['m7g.large@icn'] });
    expect(href).not.toContain('zz');
    expect(href).not.toContain('..');
  });
  it('is no link for conditions that are not conditions', () => {
    for (const filters of [null, 'all', { sel: 'x' }, { ...DEFAULT_FIND, regions: null }, { ...DEFAULT_FIND, vcpu: 4 }]) {
      expect(refHref({ kind: 'find', filters } as unknown as ChatRef), JSON.stringify(filters)).toBeNull();
    }
  });
  it('opens the GPU screen with the model, the version, the context and the region', () => {
    const href = refHref(gpu());
    expect(href?.startsWith('/gpu?')).toBe(true);
    expect(parseGpu(queryOf(href))).toMatchObject({ model: 'Qwen/Qwen2.5-7B-Instruct', variant: 'q4_k_m', context: 32_768, concurrency: 4, region: 'icn' });
    expect(parseGpu(queryOf(refHref(gpu({ variant: null, region: 'all' })))).region).toBe('all');
    expect(parseGpu(queryOf(refHref(gpu({ variant: null })))).variant).toBeNull();
  });
  it('is no link for a model, a version or a region the GPU screen cannot open', () => {
    for (const over of [{ model: '../x' }, { model: 'custom' }, { model: 'custom', variant: null }, { model: 'no-slash' }, { variant: 'BAD VARIANT' }, { region: 'zz' }, { context: 12 }, { concurrency: 0 }, { context: Number.NaN }]) {
      expect(refHref(gpu(over)), JSON.stringify(over)).toBeNull();
    }
  });
  it('opens the screen of a type, in its region when it has one', () => {
    expect(refHref({ kind: 'type', type: 'g6.xlarge', region: 'icn' })).toBe('/?open=g6.xlarge&region=icn');
    expect(refHref({ kind: 'type', type: 'g6.xlarge', region: null })).toBe('/?open=g6.xlarge');
  });
  it('is no link for a type or a region that is not one', () => {
    for (const ref of [
      { kind: 'type', type: '../x', region: 'icn' },
      { kind: 'type', type: 'G6.XLARGE', region: null },
      { kind: 'type', type: 'g6.xlarge&mode=gpu', region: null },
      { kind: 'type', type: 'g6.xlarge', region: 'zz' },
      { kind: 'type', type: 'g6.xlarge', region: 'all' },
      { kind: 'type', type: 7, region: null },
    ]) {
      expect(refHref(ref as unknown as ChatRef), JSON.stringify(ref)).toBeNull();
    }
  });
  it('opens the forecast screen with the type first, in the Region of the forecast', () => {
    expect(refHref({ kind: 'forecast', type: 'g6.xlarge', region: 'icn' })).toBe('/forecast?type=g6.xlarge&region=ap-northeast-2');
    const href = refHref({ kind: 'forecast', type: 'p5.48xlarge', region: 'iad' });
    expect(href).toBe('/forecast?type=p5.48xlarge&region=us-east-1');
    // as the forecast screen reads an address
    const query = new URLSearchParams(href!.split('?')[1]);
    expect(forecastRegion(query)).toBe('us-east-1');
    expect(query.get('type')).toBe('p5.48xlarge');
  });
  it('is no link for a forecast of a type or a Region that is not one', () => {
    for (const ref of [
      { kind: 'forecast', type: 'g6.xlarge', region: 'zz' },
      { kind: 'forecast', type: 'g6.xlarge', region: 'all' },
      { kind: 'forecast', type: 'g6.xlarge', region: 'ap-northeast-2' },
      { kind: 'forecast', type: 'G6.XLARGE', region: 'icn' },
      { kind: 'forecast', type: 'g6.xlarge&region=us-east-1', region: 'icn' },
      { kind: 'forecast', type: '../x', region: 'icn' },
      { kind: 'forecast', type: 'g6.xlarge', region: null },
    ]) {
      expect(refHref(ref as unknown as ChatRef), JSON.stringify(ref)).toBeNull();
    }
  });
  it('never throws, whatever it is given', () => {
    for (const ref of [null, undefined, 7, 'find', {}, { kind: 'find' }, { kind: 'gpu' }, { kind: 'type' }, { kind: 'page', url: 'javascript:alert(1)' }]) {
      expect(refHref(ref as unknown as ChatRef), JSON.stringify(ref)).toBeNull();
    }
  });
});

describe('refLabel', () => {
  it('names the table for a search and a GPU list, and the type for a type', () => {
    expect(refLabel(find({}))).toEqual({ key: 'chat.ref.table' });
    expect(refLabel(gpu())).toEqual({ key: 'chat.ref.table' });
    expect(refLabel({ kind: 'type', type: 'g6.xlarge', region: 'icn' })).toEqual({ key: 'chat.ref.type', vars: { type: 'g6.xlarge' } });
  });
  it('names the forecast screen of the type for a forecast', () => {
    const label = refLabel({ kind: 'forecast', type: 'g6.xlarge', region: 'icn' });
    expect(label).toEqual({ key: 'chat.ref.forecast', vars: { type: 'g6.xlarge' } });
    expect(translate('ko', label.key, label.vars)).toBe('g6.xlarge 예측 화면');
    expect(translate('en', label.key, label.vars)).toBe('Forecast of g6.xlarge');
  });
});

describe('isChatRef', () => {
  it('takes the four kinds of reference', () => {
    for (const ref of [find({}), gpu(), gpu({ variant: null }), { kind: 'type', type: 'g6.xlarge', region: null }, { kind: 'forecast', type: 'g6.xlarge', region: 'icn' }]) expect(isChatRef(ref), JSON.stringify(ref)).toBe(true);
  });
  it('refuses anything else', () => {
    for (const ref of [null, 7, 'type', [], {}, { kind: 'page' }, { kind: 'find' }, { kind: 'find', filters: [] }, { kind: 'gpu', model: 7 }, { kind: 'type', type: 'g6.xlarge' }, { kind: 'type', type: 'g6.xlarge', region: 7 }, { kind: 'forecast', type: 'g6.xlarge', region: null }]) {
      expect(isChatRef(ref), JSON.stringify(ref)).toBe(false);
    }
  });
});
