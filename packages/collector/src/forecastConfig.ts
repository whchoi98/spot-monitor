import { z } from 'zod';
import { REGIONS } from '@spot-monitor/shared';
import data from './config/forecast.json' with { type: 'json' };

const REGION_CODES = REGIONS.map((r) => r.code);

const Pair = z.object({
  type: z.string().regex(/^[a-z0-9-]+\.[a-z0-9-]+$/),
  region: z.string().refine((region) => REGION_CODES.includes(region), 'not a region of regions.json'),
});

const Config = z
  .object({
    /** series in one request to the serving server */
    chunk: z.number().int().min(16).max(1024),
    /** over how many runs the general types are spread; 1 forecasts everything every run */
    generalGroups: z.number().int().min(1).max(6),
    /** the pairs an explanation is made for once a day */
    explain: z.array(Pair).max(8),
  })
  .superRefine((config, ctx) => {
    const seen = new Set<string>();
    config.explain.forEach((pair, i) => {
      const key = `${pair.region} ${pair.type}`;
      if (seen.has(key)) ctx.addIssue({ code: 'custom', message: `duplicate pair: ${key}`, path: ['explain', i] });
      seen.add(key);
    });
  });

export type ForecastConfig = z.infer<typeof Config>;

/** Reads a forecast configuration. Throws with the path of every value that breaks a rule. */
export function parseForecastConfig(raw: unknown): ForecastConfig {
  const parsed = Config.safeParse(raw);
  if (parsed.success) return parsed.data;
  const issues = parsed.error.issues.map((issue) => `${issue.path.join('.') || '(root)'}: ${issue.message}`);
  throw new Error(`forecast.json: ${issues.join('; ')}`);
}

/** What the forecast job runs with. config/forecast.json is the only place it is written. */
export const FORECAST_CONFIG: ForecastConfig = parseForecastConfig(data);
