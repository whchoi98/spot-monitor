import type { GpuSpec, InstanceCatalog, Need } from '@spot-monitor/shared';
import { describe, expect, it } from 'vitest';
import { catalogOf, spec } from '../../testing/status.js';
import { gpuMemoryMarks, needBars } from './needBars.js';

const GIB = 1024 ** 3;
const need = (gib: number): Need => ({ fileBytes: gib * GIB, overheadBytes: 0, kvBytes: 0, kvKind: 'arch', totalBytes: gib * GIB });
const gpu = (name: string, gib: number, count = 1): GpuSpec => ({ name, maker: 'NVIDIA', count, memMiBEach: gib * 1024, memMiBTotal: gib * 1024 * count });
/** a catalog whose regions offer the named types */
function offered(types: Array<[type: string, gpu: GpuSpec | null]>, regions: Record<string, string[]>): InstanceCatalog {
  const catalog = catalogOf(types.map(([type, g]) => spec(type, 4, 16, g)));
  for (const [code, list] of Object.entries(regions)) {
    catalog.regions[code] = { azs: {}, offerings: Object.fromEntries(list.map((type) => [type, ['az1']])), onDemand: {} };
  }
  return catalog;
}

describe('needBars', () => {
  it('has a bar per version, in the order given, in GiB with two decimals', () => {
    const versions = [{ id: 'orig', label: 'BF16', need: need(15.126) }, { id: 'awq', label: 'AWQ 4bit', need: need(5.5) }];
    expect(needBars(versions)).toEqual([{ id: 'orig', label: 'BF16', gib: 15.13 }, { id: 'awq', label: 'AWQ 4bit', gib: 5.5 }]);
    expect(needBars([])).toEqual([]);
  });
  it('tells versions of the same name apart by their id: a chart adds the bars of one name together', () => {
    const versions = [{ id: 'orig', label: 'FP8', need: need(10) }, { id: 'fp8', label: 'FP8', need: need(9) }, { id: 'awq', label: 'AWQ', need: need(5) }];
    expect(needBars(versions)).toEqual([{ id: 'orig', label: 'FP8 (orig)', gib: 10 }, { id: 'fp8', label: 'FP8 (fp8)', gib: 9 }, { id: 'awq', label: 'AWQ', gib: 5 }]);
  });
  it('leaves out a version whose need is not a positive number', () => {
    expect(needBars([{ id: 'a', label: 'A', need: need(Number.NaN) }, { id: 'b', label: 'B', need: need(0) }, { id: 'c', label: 'C', need: need(2) }])).toEqual([{ id: 'c', label: 'C', gib: 2 }]);
  });
});

describe('gpuMemoryMarks', () => {
  const types: Array<[string, GpuSpec | null]> = [
    ['g4.x', gpu('T4', 16)], ['g5.x', gpu('A10G', 24)], ['g6.x', gpu('L4', 24)], ['g6e.x', gpu('L40S', 48)], ['p4.x', gpu('A100', 40, 8)], ['p5.x', gpu('H100', 80, 8)], ['m7g.x', null],
  ];
  const all = types.map(([type]) => type);
  const bars = [{ gib: 30 }, { gib: 12 }];

  it('lists the memory of one GPU of the types the regions offer, within the range of the bars, in rising order', () => {
    // from half of the smallest bar (6) to one and a half of the largest (45)
    expect(gpuMemoryMarks(offered(types, { 'us-east-1': all }), ['us-east-1'], bars)).toEqual([16, 24, 40]);
  });
  it('looks only at the regions asked for', () => {
    const catalog = offered(types, { 'us-east-1': ['g4.x'], 'us-west-2': all });
    expect(gpuMemoryMarks(catalog, ['us-east-1'], bars)).toEqual([16]);
    expect(gpuMemoryMarks(catalog, ['ap-northeast-2'], bars)).toEqual([]);
  });
  it('keeps the four values that the most types have when there are more', () => {
    const many: Array<[string, GpuSpec | null]> = [
      ['a.1', gpu('A', 8)], ['b.1', gpu('B', 12)], ['b.2', gpu('B', 12)], ['c.1', gpu('C', 16)], ['c.2', gpu('C', 16)],
      ['d.1', gpu('D', 24)], ['d.2', gpu('D', 24)], ['e.1', gpu('E', 32)], ['e.2', gpu('E', 32)], ['f.1', gpu('F', 40)],
    ];
    const catalog = offered(many, { 'us-east-1': many.map(([type]) => type) });
    // 16 is too close to 12 for a label of its own (see the next test), so the next value takes its place
    expect(gpuMemoryMarks(catalog, ['us-east-1'], [{ gib: 30 }, { gib: 10 }])).toEqual([12, 24, 32, 40]);
  });
  it('keeps one of two values that are too close for two labels: the one more types have, or the smaller', () => {
    const close: Array<[string, GpuSpec | null]> = [['t.1', gpu('T4', 15)], ['v.1', gpu('V100', 16)], ['v.2', gpu('V100', 16)], ['a.1', gpu('A10G', 22.4)], ['l.1', gpu('L4', 24)]];
    const catalog = offered(close, { 'us-east-1': close.map(([type]) => type) });
    // the largest value on the axis is 24: values under 3.6 apart would put the label of one on the line of the other
    expect(gpuMemoryMarks(catalog, ['us-east-1'], [{ gib: 16.04 }, { gib: 5.24 }])).toEqual([16, 22.4]);
    const top: Array<[string, GpuSpec | null]> = [['h.1', gpu('H100', 79.6)], ['a.1', gpu('A100', 80)]];
    expect(gpuMemoryMarks(offered(top, { 'us-east-1': ['h.1', 'a.1'] }), ['us-east-1'], [{ gib: 72 }, { gib: 32 }])).toEqual([79.6]);
  });
  it('is empty without bars or without a GPU type', () => {
    expect(gpuMemoryMarks(offered(types, { 'us-east-1': all }), ['us-east-1'], [])).toEqual([]);
    expect(gpuMemoryMarks(offered([['m7g.x', null]], { 'us-east-1': ['m7g.x'] }), ['us-east-1'], bars)).toEqual([]);
  });
});
