import { describe, expect, it } from 'vitest';
import { DEFAULT_EXPLAIN_PER_DAY, forecastDeps } from './deps.js';

describe('forecastDeps', () => {
  it('reads FORECAST_PER_DAY as the API does: empty or missing is the default, 0 turns the explanations off', () => {
    expect(DEFAULT_EXPLAIN_PER_DAY).toBe(300);
    expect(forecastDeps({}).explainPerDay).toBe(300);
    expect(forecastDeps({ FORECAST_PER_DAY: '' }).explainPerDay).toBe(300);
    expect(forecastDeps({ FORECAST_PER_DAY: '  ' }).explainPerDay).toBe(300);
    expect(forecastDeps({ FORECAST_PER_DAY: '0' }).explainPerDay).toBe(0);
    expect(forecastDeps({ FORECAST_PER_DAY: '50' }).explainPerDay).toBe(50);
    expect(forecastDeps({ FORECAST_PER_DAY: 'many' }).explainPerDay).toBe(300);
    expect(forecastDeps({ FORECAST_PER_DAY: '1.5' }).explainPerDay).toBe(300);
  });
});
