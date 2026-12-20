import { ADVISOR_LAYER_KEY, PK_COLLECT, advisorHistoryKey, readJsonGz } from '@spot-monitor/store';
import { describe, expect, it } from 'vitest';
import type { AdvisorLayer } from '../layers.js';
import { runOnce } from '../runJob.js';
import { fakeDeps, fixture, seedEmptyCatalog } from '../testing/fakes.js';
import { ADVISOR_URL, parseAdvisor, runAdvisor } from './advisor.js';

type Raw = { ranges: unknown; spot_advisor: Record<string, Record<string, Record<string, { r: number; s: number }>>> };
const raw = () => fixture<Raw>('advisor/spot-advisor.json');
const REGIONS = ['us-east-1', 'ap-northeast-2'];
const DAY1 = 1797638400; // 2026-12-19T00:00:00Z
const layerOf = (deps: ReturnType<typeof fakeDeps>) => readJsonGz<AdvisorLayer>(deps.objects, ADVISOR_LAYER_KEY);

describe('parseAdvisor', () => {
  it('keeps the Linux range and savings of each type', () => {
    const layer = parseAdvisor(raw(), REGIONS, 42);
    expect(layer.fetchedAt).toBe(42);
    expect(layer.regions['us-east-1']!['g6e.4xlarge']).toEqual(raw().spot_advisor['us-east-1']!['Linux']!['g6e.4xlarge']);
  });
  it('drops Windows values and regions outside the list', () => {
    const data = raw();
    data.spot_advisor['us-east-1']!['Windows'] = { 'm7g.large': { r: 0, s: 1 } };
    data.spot_advisor['eu-west-1'] = { Linux: { 'm7g.large': { r: 1, s: 50 } } };
    const layer = parseAdvisor(data, REGIONS, 42);
    expect(Object.keys(layer.regions).sort()).toEqual(['ap-northeast-2', 'us-east-1']);
    expect(JSON.stringify(layer)).not.toContain('Windows');
  });
  it('gives a listed region that the data lacks an empty map', () => {
    expect(parseAdvisor(raw(), ['us-west-2'], 42).regions).toEqual({ 'us-west-2': {} });
  });
  it('rejects an unexpected format', () => {
    expect(() => parseAdvisor({ ranges: [] }, REGIONS, 42)).toThrow('advisor: unexpected format');
    const data = raw();
    data.spot_advisor['us-east-1']!['Linux']!['m7g.large'] = { r: 5, s: 10 };
    expect(() => parseAdvisor(data, REGIONS, 42)).toThrow('advisor: unexpected format');
  });
});

describe('runAdvisor', () => {
  it('writes the layer and a history object on the first run', async () => {
    let asked = '';
    const deps = fakeDeps({ regions: REGIONS, now: DAY1 + 60, fetchJson: async (url) => ((asked = url), raw()) });
    await seedEmptyCatalog(deps);
    const result = await runAdvisor(deps);
    expect(asked).toBe(ADVISOR_URL);
    expect(result.count).toBe(19);
    expect((await layerOf(deps))!.fetchedAt).toBe(DAY1 + 60);
    expect(await readJsonGz(deps.objects, advisorHistoryKey('2026-12-19'))).toEqual(await layerOf(deps));
  });
  it('updates fetchedAt without a new history object when nothing changed', async () => {
    const deps = fakeDeps({ regions: REGIONS, now: DAY1 + 60, fetchJson: async () => raw() });
    await seedEmptyCatalog(deps);
    await runAdvisor(deps);
    deps.clock.now = DAY1 + 86400 + 60;
    await runAdvisor(deps);
    expect((await layerOf(deps))!.fetchedAt).toBe(DAY1 + 86400 + 60);
    expect(await readJsonGz(deps.objects, advisorHistoryKey('2026-12-20'))).toBeNull();
  });
  it('writes a history object for the day the content changed', async () => {
    let data = raw();
    const deps = fakeDeps({ regions: REGIONS, now: DAY1 + 60, fetchJson: async () => data });
    await seedEmptyCatalog(deps);
    await runAdvisor(deps);
    data = raw();
    data.spot_advisor['us-east-1']!['Linux']!['g6e.4xlarge'] = { r: 0, s: 70 };
    deps.clock.now = DAY1 + 86400 + 60;
    await runAdvisor(deps);
    const history = await readJsonGz<AdvisorLayer>(deps.objects, advisorHistoryKey('2026-12-20'));
    expect(history!.regions['us-east-1']!['g6e.4xlarge']).toEqual({ r: 0, s: 70 });
  });
  it('keeps the previous layer and records the error when the download fails', async () => {
    let fail = false;
    const deps = fakeDeps({
      regions: REGIONS, now: DAY1 + 60,
      fetchJson: async () => {
        if (fail) throw new Error('GET returned 503');
        return raw();
      },
    });
    await seedEmptyCatalog(deps);
    await runOnce(deps, 'advisor', () => runAdvisor(deps));
    const before = await layerOf(deps);
    fail = true;
    deps.clock.now = DAY1 + 3600;
    expect(await runOnce(deps, 'advisor', () => runAdvisor(deps))).toEqual({ failed: ['all'] });
    expect(await layerOf(deps)).toEqual(before);
    expect(await deps.table.getItem(PK_COLLECT, 'advisor#all')).toMatchObject({ okAt: DAY1 + 60, errAt: DAY1 + 3600, err: 'Error: GET returned 503' });
  });
});
