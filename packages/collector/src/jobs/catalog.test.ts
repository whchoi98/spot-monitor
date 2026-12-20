import type { InstanceCatalog } from '@spot-monitor/shared';
import { INSTANCE_CATALOG_KEY, PK_COLLECT, readJsonGz, writeJsonGz } from '@spot-monitor/store';
import { describe, expect, it } from 'vitest';
import { toInstanceSpec } from '../aws/ec2.js';
import { parseOnDemandPrice } from '../aws/pricing.js';
import { fakeDeps, fixture, rawInstanceType } from '../testing/fakes.js';
import { runCatalog } from './catalog.js';

const fxPrice = (type: string): string => {
  const item = fixture<{ PriceList: string[] }>('pricing/get-products.json').PriceList.find((s) => s.includes(`"instanceType":"${type}"`));
  if (!item) throw new Error(`no price fixture for ${type}`);
  return item;
};
const readCatalog = (deps: ReturnType<typeof fakeDeps>) => readJsonGz<InstanceCatalog>(deps.objects, INSTANCE_CATALOG_KEY);

describe('toInstanceSpec', () => {
  it('reads vCPU, memory, architecture and GPU of a GPU type', () => {
    expect(toInstanceSpec(rawInstanceType('g6e.4xlarge'))).toEqual({
      type: 'g6e.4xlarge', family: 'g6e', size: '4xlarge', vcpu: 16, memMiB: 131072, arch: ['x86_64'],
      gpu: { name: 'L40S', maker: 'NVIDIA', count: 1, memMiBEach: 45776, memMiBTotal: 45776 },
    });
  });
  it('multiplies GPU memory by the GPU count', () => {
    expect(toInstanceSpec(rawInstanceType('p5.48xlarge')).gpu).toMatchObject({ name: 'H100', count: 8, memMiBEach: 81920, memMiBTotal: 655360 });
    expect(toInstanceSpec(rawInstanceType('g5.12xlarge')).gpu).toMatchObject({ name: 'A10G', count: 4, memMiBEach: 22888, memMiBTotal: 91552 });
  });
  it('has no GPU for a general type', () => {
    expect(toInstanceSpec(rawInstanceType('m7g.large'))).toMatchObject({ vcpu: 2, memMiB: 8192, arch: ['arm64'], gpu: null });
  });
});

describe('parseOnDemandPrice', () => {
  it('reads the hourly USD price of a price list item', () => {
    expect(parseOnDemandPrice(fxPrice('c6g.large'))).toEqual({ type: 'c6g.large', usdPerHour: 0.077 });
  });
  it('returns null for an item without a price or invalid JSON', () => {
    expect(parseOnDemandPrice('{"product":{}}')).toBeNull();
    expect(parseOnDemandPrice('not json')).toBeNull();
  });
});

describe('runCatalog', () => {
  it('maps every AZ ID to its name and lists offerings per type', async () => {
    const deps = fakeDeps();
    const result = await runCatalog(deps);
    expect(result.failed).toEqual([]);
    const catalog = (await readCatalog(deps))!;
    expect(catalog.builtAt).toBe(deps.clock.now);
    expect(catalog.regions['ap-northeast-2']!.azs).toEqual({
      'apne2-az1': 'ap-northeast-2a', 'apne2-az2': 'ap-northeast-2b', 'apne2-az3': 'ap-northeast-2c', 'apne2-az4': 'ap-northeast-2d',
    });
    expect(catalog.regions['ap-northeast-2']!.offerings['p5.48xlarge']!.length).toBe(1);
    expect(catalog.regions['ap-northeast-2']!.offerings['m7g.large']!.length).toBe(4);
    expect(catalog.regions['ap-northeast-2']!.onDemand['c6g.large']).toBe(0.077);
    expect(catalog.specs['g6e.4xlarge']!.gpu!.name).toBe('L40S');
    expect(await deps.table.getItem(PK_COLLECT, 'catalog#ap-northeast-2')).toMatchObject({ okAt: deps.clock.now, count: 10 });
  });

  it('leaves a type that no AZ offers out of the offerings', async () => {
    const deps = fakeDeps({
      regions: ['ap-northeast-2'],
      ec2: { offerings: async () => [{ type: 'm7g.large', azId: 'apne2-az1' }] },
    });
    await runCatalog(deps);
    const region = (await readCatalog(deps))!.regions['ap-northeast-2']!;
    expect(Object.keys(region.offerings)).toEqual(['m7g.large']);
  });

  it('keeps the previous On-Demand prices of a region whose pricing call fails and reports it', async () => {
    const deps = fakeDeps({
      pricing: {
        onDemandLinux: async (region) => {
          if (region === 'us-east-1') throw new Error('pricing down');
          return { 'c6g.large': 0.08 };
        },
      },
    });
    const previous: InstanceCatalog = {
      builtAt: 1, specs: {},
      regions: {
        'us-east-1': { azs: {}, offerings: {}, onDemand: { 'c6g.large': 0.068 } },
        'ap-northeast-2': { azs: {}, offerings: {}, onDemand: { 'c6g.large': 0.077 } },
      },
    };
    await writeJsonGz(deps.objects, INSTANCE_CATALOG_KEY, previous);
    const result = await runCatalog(deps);
    expect(result.failed).toEqual(['us-east-1']);
    const catalog = (await readCatalog(deps))!;
    expect(catalog.regions['us-east-1']!.onDemand).toEqual({ 'c6g.large': 0.068 });
    expect(Object.keys(catalog.regions['us-east-1']!.azs).length).toBe(6);
    expect(catalog.regions['ap-northeast-2']!.onDemand).toEqual({ 'c6g.large': 0.08 });
    expect(await deps.table.getItem(PK_COLLECT, 'catalog#us-east-1')).toMatchObject({ errAt: deps.clock.now });
  });

  it('keeps the previous catalog of a region whose EC2 call fails and replaces the others', async () => {
    const base = fakeDeps();
    const deps = fakeDeps({
      ec2: {
        zones: async (region) => {
          if (region === 'us-east-1') throw new Error('ec2 down');
          return base.ec2.zones(region);
        },
      },
    });
    const kept = { azs: { 'use1-az9': 'us-east-1z' }, offerings: { 'old.large': ['use1-az9'] }, onDemand: { 'old.large': 1 } };
    const previous: InstanceCatalog = {
      builtAt: 1,
      specs: { 'old.large': { type: 'old.large', family: 'old', size: 'large', vcpu: 2, memMiB: 4096, arch: ['x86_64'], gpu: null } },
      regions: { 'us-east-1': kept, 'ap-northeast-2': { azs: {}, offerings: {}, onDemand: {} } },
    };
    await writeJsonGz(deps.objects, INSTANCE_CATALOG_KEY, previous);
    const result = await runCatalog(deps);
    expect(result.failed).toEqual(['us-east-1']);
    const catalog = (await readCatalog(deps))!;
    expect(catalog.regions['us-east-1']).toEqual(kept);
    expect(catalog.specs['old.large']).toBeDefined();
    expect(Object.keys(catalog.regions['ap-northeast-2']!.azs).length).toBe(4);
  });

  it('writes nothing when every region fails and there is no previous catalog', async () => {
    const deps = fakeDeps({ ec2: { zones: async () => Promise.reject(new Error('ec2 down')) } });
    const result = await runCatalog(deps);
    expect(result.failed.sort()).toEqual(['ap-northeast-2', 'us-east-1']);
    expect(await readCatalog(deps)).toBeNull();
  });
});
