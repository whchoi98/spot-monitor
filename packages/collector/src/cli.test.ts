import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MemoryTableStore, PK_COLLECT, collectSk } from '@spot-monitor/store';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { USAGE, main } from './cli.js';
import type { CollectStatus } from './runJob.js';

describe('cli: the forecast job', () => {
  let dir: string;
  let lines: Array<Record<string, unknown>>;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'spot-monitor-cli-'));
    lines = [];
    vi.spyOn(console, 'log').mockImplementation((text: string) => void lines.push(JSON.parse(text) as Record<string, unknown>));
  });
  afterEach(() => {
    vi.restoreAllMocks();
    rmSync(dir, { recursive: true, force: true });
  });
  const status = () => MemoryTableStore.load(join(dir, 'table.json')).getItem<CollectStatus>(PK_COLLECT, collectSk('forecast', 'all'));

  it('names the job and its flag in the usage text', () => {
    expect(USAGE).toContain('|forecast>');
    expect(USAGE).toContain('[--backtest-only]');
  });
  it('runs the job and records its failure in the collection status', async () => {
    // a folder without a catalog: the job ends before it asks for a forecast
    expect(await main(['forecast', '--data-dir', dir], {})).toBe(1);
    const recorded = (await status())!;
    expect(recorded.okAt).toBeNull();
    expect(recorded.err).toContain('forecast: catalog');
  });
  it('does the backtest alone with --backtest-only and leaves the collection status as it is', async () => {
    expect(await main(['forecast', '--backtest-only', '--data-dir', dir], {})).toBe(1);
    expect(await status()).toBeNull();
    expect(lines).toContainEqual(expect.objectContaining({ job: 'forecast', backtest: 'run', ok: false, err: expect.stringContaining('forecast: catalog') }));
  });
});
