import { PK_COLLECT } from '@spot-monitor/store';
import { describe, expect, it } from 'vitest';
import { runOnce, runPerRegion } from './runJob.js';
import { fakeDeps } from './testing/fakes.js';

const REGIONS = ['us-east-1', 'us-west-2', 'ap-northeast-1', 'ap-northeast-2'];

describe('runPerRegion', () => {
  it('records success for the regions that worked and names the one that failed', async () => {
    const deps = fakeDeps({ regions: REGIONS, now: 5000 });
    const { failed } = await runPerRegion(deps, 'prices', async (region) => {
      if (region === 'us-west-2') throw new Error('boom');
      return { count: 7 };
    });
    expect(failed).toEqual(['us-west-2']);
    for (const region of ['us-east-1', 'ap-northeast-1', 'ap-northeast-2']) {
      expect(await deps.table.getItem(PK_COLLECT, `prices#${region}`)).toMatchObject({ okAt: 5000, count: 7 });
    }
  });

  it('keeps the previous success time of a failing region and records the error', async () => {
    const deps = fakeDeps({ regions: REGIONS, now: 5000 });
    await deps.table.putItem(PK_COLLECT, 'prices#us-west-2', { okAt: 4000, count: 3, errAt: null, err: null });
    const long = 'x'.repeat(500);
    await runPerRegion(deps, 'prices', async (region) => {
      if (region === 'us-west-2') throw Object.assign(new Error(long), { name: 'ThrottlingException' });
      return { count: 1 };
    });
    const item = await deps.table.getItem<{ okAt: number; count: number; errAt: number; err: string }>(PK_COLLECT, 'prices#us-west-2');
    expect(item).toMatchObject({ okAt: 4000, count: 3, errAt: 5000 });
    expect(item!.err.startsWith('ThrottlingException: xxx')).toBe(true);
    expect(item!.err.length).toBe(300);
  });

  it('keeps the last error on a later success', async () => {
    const deps = fakeDeps({ regions: ['us-east-1'], now: 6000 });
    await deps.table.putItem(PK_COLLECT, 'prices#us-east-1', { okAt: 4000, count: 3, errAt: 5000, err: 'Error: old' });
    await runPerRegion(deps, 'prices', async () => ({ count: 9 }));
    expect(await deps.table.getItem(PK_COLLECT, 'prices#us-east-1')).toEqual({ okAt: 6000, count: 9, errAt: 5000, err: 'Error: old' });
  });

  it('starts every region before any of them finishes', async () => {
    const deps = fakeDeps({ regions: REGIONS });
    const started: string[] = [];
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const done = runPerRegion(deps, 'prices', async (region) => {
      started.push(region);
      await gate;
      return { count: 0 };
    });
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(started.sort()).toEqual([...REGIONS].sort());
    release();
    expect((await done).failed).toEqual([]);
  });

  it('does not throw when the status write fails', async () => {
    const deps = fakeDeps({ regions: REGIONS });
    deps.table.putItem = async () => {
      throw new Error('table down');
    };
    const { failed } = await runPerRegion(deps, 'prices', async () => ({ count: 1 }));
    expect(failed.sort()).toEqual([...REGIONS].sort());
  });
});

describe('runOnce', () => {
  it('records one item for region "all"', async () => {
    const deps = fakeDeps({ now: 7000 });
    expect(await runOnce(deps, 'advisor', async () => ({ count: 2 }))).toEqual({ failed: [] });
    expect(await deps.table.getItem(PK_COLLECT, 'advisor#all')).toMatchObject({ okAt: 7000, count: 2 });
    expect(await runOnce(deps, 'advisor', async () => Promise.reject(new Error('down')))).toEqual({ failed: ['all'] });
  });
  it('writes no status for a run that reports it was skipped', async () => {
    const deps = fakeDeps({ now: 7000 });
    await runOnce(deps, 'scores', async () => ({ count: 4 }));
    deps.clock.now = 7600;
    expect(await runOnce(deps, 'scores', async () => ({ count: 0, skipped: true }))).toEqual({ failed: [] });
    expect(await deps.table.getItem(PK_COLLECT, 'scores#all')).toMatchObject({ okAt: 7000, count: 4 });
  });
});
