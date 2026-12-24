import { readFileSync } from 'node:fs';
import { CHAT, CONTEXT_STEPS, MIN_STEPS, PATH_STEPS, PREDICTION_STEPS, REGIONS, TOOL_NAMES, en, ko } from '@spot-monitor/shared';
import { describe, expect, it } from 'vitest';
import { SNAPSHOT_REFRESH_MS } from '../status/regionState.js';
import { FACTS, archParams } from './facts.js';

// The numbers of the explanation, held to where the system reads them from. Tests run at the repository root.
const text = (path: string): string => readFileSync(path, 'utf8');

/** The schedule of each CronJob by its short name. */
function schedules(): Record<string, string> {
  const out: Record<string, string> = {};
  for (const doc of `${text('infra/k8s/cronjobs.yaml')}\n---\n${text('infra/k8s/chronos.yaml')}`.split(/^---$/m)) {
    const name = /^ {2}name: spot-monitor-(\w+)$/m.exec(doc)?.[1];
    const schedule = /^ {2}schedule: "([^"]+)"$/m.exec(doc)?.[1];
    if (name && schedule) out[name] = schedule;
  }
  return out;
}

describe('FACTS', () => {
  it('names the schedules the jobs run on', () => {
    const jobs = schedules();
    expect(jobs['prices']).toBe(`*/${FACTS.pricesMin} * * * *`);
    const [first, second] = (jobs['scores'] ?? '').split(' ')[0]!.split(',').map(Number);
    expect(second! - first!).toBe(FACTS.scoresMin);
    expect(jobs['advisor']).toBe(`15 */${FACTS.advisorHours} * * *`);
    expect(jobs['forecast']).toBe(`${FACTS.forecastMinute} * * * *`);
    expect(jobs['chronos']).toBe(`${FACTS.gpuMinute} * * * *`);
    // once a day each
    for (const name of ['catalog', 'models']) expect(jobs[name]).toMatch(/^\d+ \d+ \* \* \*$/);
  });
  it('says that the GPU server is Spot capacity first and ends after the forecast, which is how it is set up', () => {
    expect(text('infra/k8s/gpu-nodepool.yaml')).toContain('{ key: karpenter.sh/capacity-type, operator: In, values: [spot, on-demand] }');
    expect(text('packages/collector/src/jobs/forecast.ts')).toContain('await deps.engine.finish()');
    for (const messages of [ko, en]) {
      expect(messages['arch.forecast.prepare.value']).toContain('{gpuMinute}');
      expect(messages['arch.forecast.prepare.text']).toMatch(/\{gpuMinute\}.*Spot.*On-Demand/);
    }
  });
  it('counts the hours, days and patches from the constants of the forecast', () => {
    expect(FACTS.contextSteps).toBe(CONTEXT_STEPS);
    expect(FACTS.contextDays).toBe(90);
    expect(FACTS.contextPatches).toBe(135);
    expect(FACTS.horizonSteps).toBe(PREDICTION_STEPS);
    expect(FACTS.horizonDays).toBe(7);
    expect(FACTS.minSteps).toBe(MIN_STEPS);
  });
  it('names the size of one request and the model the server runs', () => {
    expect((JSON.parse(text('packages/collector/src/config/forecast.json')) as { chunk: number }).chunk).toBe(FACTS.chunk);
    // the figures below are of this model at this revision (its card and its config.json)
    expect((JSON.parse(text('serving/chronos/models.json')) as { base: { name: string; revision: string } }).base).toMatchObject({ name: 'chronos-3-base', revision: expect.stringMatching(/^b65dbfd2/) });
    expect(FACTS).toMatchObject({ patch: 16, layers: 24, quantiles: 103, paramsM: 473, fileMB: 947 });
  });
  it('names the refresh, the Pods, the regions, the stored steps, the tools and the model calls as they are', () => {
    expect(FACTS.refreshSec * 1000).toBe(SNAPSHOT_REFRESH_MS);
    // the server looks for new files as often
    expect(text('packages/api/src/data/objectCache.ts')).toContain(`start(intervalMs = ${FACTS.refreshSec}_000)`);
    expect(text('infra/k8s/api.yaml')).toMatch(new RegExp(`^ {2}replicas: ${FACTS.apiPods}$`, 'm'));
    expect(FACTS).toMatchObject({ regions: REGIONS.length, pathSteps: PATH_STEPS.length, tools: TOOL_NAMES.length, modelCalls: CHAT.maxModelCalls });
    // the texts name the first and the last of the stored steps
    expect([PATH_STEPS[0], PATH_STEPS.at(-1)]).toEqual([6, FACTS.horizonSteps]);
  });
  it('says every series is forecast every hour, which holds while the general types are one group', () => {
    expect((JSON.parse(text('packages/collector/src/config/forecast.json')) as { generalGroups: number }).generalGroups).toBe(1);
  });
  it('names the models that write the explanations and answer in the chat as they are set', () => {
    const named = (path: string): string => {
      const [, family = '', major, minor] = /'global\.anthropic\.claude-([a-z]+)-(\d+)-(\d+)'/.exec(text(path)) ?? [];
      return `Claude ${family.charAt(0).toUpperCase()}${family.slice(1)} ${major}.${minor}`;
    };
    for (const messages of [ko, en]) {
      expect(messages['arch.forecast.explain.text']).toContain(named('packages/forecast/src/explain.ts'));
      expect(messages['arch.chat.think.text']).toContain(named('packages/api/src/config.ts'));
    }
  });
});

describe('archParams', () => {
  it('writes the numbers in the way of the language', () => {
    expect(archParams('ko')).toMatchObject({ contextSteps: '2,160', chunk: '1,024', params: '4억 7,300만', patch: '16' });
    expect(archParams('en')).toMatchObject({ contextSteps: '2,160', params: '473 million' });
  });
});
