import { PATH_STEPS, toSeriesForecast } from '@spot-monitor/shared';
import type { AzForecast, ForecastSummary, InstanceSpec, StoredSeries } from '@spot-monitor/shared';

// What the tests of this package explain: one GPU type with a price forecast per AZ and a score forecast.

export const G = 1_800_000_000;
const stored = (last: number): StoredSeries => ({
  last, avg7: last * 1.01, days: 60,
  q: PATH_STEPS.map((_, i) => [last * (0.95 - i * 0.005), last * (1 + i * 0.004), last * (1.08 + i * 0.01)].map((v) => Math.round(v * 1e6) / 1e6)),
});
const az = (name: string, last: number): AzForecast => ({ ...toSeriesForecast(stored(last), G, 'price'), az: name, azId: `${name}-id` });

export const SPEC: InstanceSpec = {
  type: 'g6.xlarge', family: 'g6', size: 'xlarge', vcpu: 4, memMiB: 16_384, arch: ['x86_64'],
  gpu: { name: 'L4', maker: 'NVIDIA', count: 1, memMiBEach: 23_034, memMiBTotal: 23_034 },
};

export function summaryOf(names: string[]): ForecastSummary {
  const azs = names.map((name, i) => az(name, 0.31 + i * 0.012));
  return {
    type: 'g6.xlarge', region: 'ap-northeast-2', model: 'chronos-3-base@b65dbfd2', generatedAt: G,
    price: { azs, lowestAz: names[0] as string, skipped: [] },
    score: { ...toSeriesForecast({ last: 7, avg7: 6.5, days: 0, q: PATH_STEPS.map(() => [6, 7, 8]) }, G, 'score'), configId: 't:g6.xlarge', kind: 'type' },
    scoreMissing: null,
    explanation: null,
    accuracy: {
      price: [
        { horizon: '24h', scope: 'own', n: 40, backtestN: 12, mape: 3.2, mapePrev: 3.9, mapeAvg7: 5.5, hitRate: 0.78 },
        { horizon: '7d', scope: 'group', n: 300, backtestN: 300, mape: 9.1, mapePrev: 8.7, mapeAvg7: 9.9, hitRate: 0.7 },
      ],
      score: [],
    },
  };
}
