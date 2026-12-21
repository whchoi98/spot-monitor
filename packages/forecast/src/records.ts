import { z } from 'zod';
import { DAY_SEC } from '@spot-monitor/shared';
import type { ForecastExplanation } from '@spot-monitor/shared';
import { SK_EXPLAIN, explainHistorySk, forecastPk } from '@spot-monitor/store';
import type { TableStore } from '@spot-monitor/store';

// Explanations in the table: the newest one of a type in a Region, and one item per explanation
// made, which the error evaluation reads to see how often the recommended AZ was the cheapest.

const EXPLAIN_TTL_SEC = 90 * DAY_SEC;

/** An explanation with the AZ that had the lowest price when it was made. */
export type StoredExplanation = ForecastExplanation & { lowestNowAz: string };

const Text = z.object({ ko: z.string(), en: z.string() });
const Item = z.object({
  madeAt: z.number(),
  basedOn: z.number(),
  recommendedAz: z.string(),
  confidence: z.enum(['high', 'medium', 'low']),
  summary: Text,
  rationale: Text,
  lowestNowAz: z.string(),
});

function parse(item: object | null): StoredExplanation | null {
  const parsed = Item.safeParse(item);
  return parsed.success ? parsed.data : null;
}

/** The newest explanation of the pair, or null. */
export async function readExplanation(table: TableStore, region: string, type: string): Promise<ForecastExplanation | null> {
  const item = parse(await table.getItem(forecastPk(region, type), SK_EXPLAIN));
  if (!item) return null;
  const { lowestNowAz: _lowestNowAz, ...explanation } = item;
  return explanation;
}

/** Stores the explanation as the newest one and in the history. Both items expire after 90 days. */
export async function writeExplanation(table: TableStore, region: string, type: string, e: StoredExplanation): Promise<void> {
  const attrs = {
    madeAt: e.madeAt,
    basedOn: e.basedOn,
    recommendedAz: e.recommendedAz,
    confidence: e.confidence,
    summary: e.summary,
    rationale: e.rationale,
    lowestNowAz: e.lowestNowAz,
    ttl: e.madeAt + EXPLAIN_TTL_SEC,
  };
  const pk = forecastPk(region, type);
  await table.putItem(pk, explainHistorySk(e.madeAt), attrs);
  await table.putItem(pk, SK_EXPLAIN, attrs);
}

/** Every explanation of the pair that has not expired, oldest first. */
export async function explanationHistory(table: TableStore, region: string, type: string): Promise<StoredExplanation[]> {
  const items = await table.queryItems(forecastPk(region, type), `${SK_EXPLAIN}#`);
  return items.map((item) => parse(item)).filter((item): item is StoredExplanation => item !== null);
}
