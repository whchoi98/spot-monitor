import { describe, expect, it } from 'vitest';
import { REGIONS } from '@spot-monitor/shared';
import data from './config/forecast.json' with { type: 'json' };
import { FORECAST_CONFIG, parseForecastConfig } from './forecastConfig.js';

const pair = (type: string, region = 'us-east-1') => ({ type, region });
const config = (over: object = {}) => ({ chunk: 256, generalGroups: 1, explain: [pair('g6e.xlarge')], ...over });

describe('forecast configuration', () => {
  it('reads the file of the repository: the measured request size and eight different pairs, two per region', () => {
    expect(parseForecastConfig(data)).toEqual(FORECAST_CONFIG);
    expect(FORECAST_CONFIG.chunk).toBe(1024);
    expect(FORECAST_CONFIG.generalGroups).toBe(1);
    expect(FORECAST_CONFIG.explain).toHaveLength(8);
    expect(new Set(FORECAST_CONFIG.explain.map((p) => `${p.region}|${p.type}`)).size).toBe(8);
    for (const region of REGIONS) expect(FORECAST_CONFIG.explain.filter((p) => p.region === region.code), region.code).toHaveLength(2);
  });
  it('accepts the limits of each value', () => {
    expect(parseForecastConfig(config({ chunk: 16, generalGroups: 6, explain: [] }))).toEqual({ chunk: 16, generalGroups: 6, explain: [] });
    expect(parseForecastConfig(config({ chunk: 1024 })).chunk).toBe(1024);
  });
  it('refuses nine pairs', () => {
    const nine = Array.from({ length: 9 }, (_, i) => pair(`m7g.${i}xlarge`));
    expect(() => parseForecastConfig(config({ explain: nine }))).toThrow(/forecast\.json: explain/);
  });
  it('refuses the same pair twice', () => {
    expect(() => parseForecastConfig(config({ explain: [pair('g6e.xlarge'), pair('g6e.xlarge')] }))).toThrow(/duplicate pair: us-east-1 g6e\.xlarge/);
    expect(parseForecastConfig(config({ explain: [pair('g6e.xlarge'), pair('g6e.xlarge', 'us-west-2')] })).explain).toHaveLength(2);
  });
  it('refuses a region that is not one of the four', () => {
    expect(() => parseForecastConfig(config({ explain: [pair('g6e.xlarge', 'eu-west-1')] }))).toThrow(/forecast\.json: explain\.0\.region/);
  });
  it('refuses a request size or a group count outside its range', () => {
    expect(() => parseForecastConfig(config({ chunk: 8 }))).toThrow(/forecast\.json: chunk/);
    expect(() => parseForecastConfig(config({ chunk: 1025 }))).toThrow(/forecast\.json: chunk/);
    expect(() => parseForecastConfig(config({ chunk: 64.5 }))).toThrow(/forecast\.json: chunk/);
    expect(() => parseForecastConfig(config({ generalGroups: 0 }))).toThrow(/forecast\.json: generalGroups/);
    expect(() => parseForecastConfig(config({ generalGroups: 7 }))).toThrow(/forecast\.json: generalGroups/);
  });
  it('refuses a name that is not an instance type, and a file of another shape', () => {
    expect(() => parseForecastConfig(config({ explain: [pair('g6e xlarge')] }))).toThrow(/forecast\.json: explain\.0\.type/);
    expect(() => parseForecastConfig({ chunk: 256 })).toThrow(/forecast\.json/);
    expect(() => parseForecastConfig(null)).toThrow(/forecast\.json/);
  });
});
