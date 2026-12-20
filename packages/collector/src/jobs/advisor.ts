import { createHash } from 'node:crypto';
import { dayKey } from '@spot-monitor/shared';
import type { Interruption } from '@spot-monitor/shared';
import { ADVISOR_LAYER_KEY, advisorHistoryKey, readJsonGz, writeJsonGz } from '@spot-monitor/store';
import { z } from 'zod';
import type { Deps } from '../deps.js';
import type { AdvisorLayer } from '../layers.js';
import type { JobResult } from '../runJob.js';
import { writeSnapshots } from '../snapshot.js';

export const ADVISOR_URL = 'https://spot-bid-advisor.s3.amazonaws.com/spot-advisor-data.json';

const Entry = z.object({ r: z.number().int().min(0).max(4), s: z.number() });
const Raw = z.object({
  spot_advisor: z.record(z.string(), z.looseObject({ Linux: z.record(z.string(), Entry).optional() })),
});

/** Keeps the Linux values of the listed regions. Throws when the document is not in the known format. */
export function parseAdvisor(raw: unknown, regions: string[], now: number): AdvisorLayer {
  const parsed = Raw.safeParse(raw);
  if (!parsed.success) throw new Error('advisor: unexpected format');
  const out: AdvisorLayer['regions'] = {};
  for (const region of regions) {
    const linux = parsed.data.spot_advisor[region]?.Linux ?? {};
    const types: Record<string, { r: Interruption; s: number }> = {};
    for (const [type, v] of Object.entries(linux)) types[type] = { r: v.r as Interruption, s: v.s };
    out[region] = types;
  }
  return { fetchedAt: now, regions: out };
}

/** SHA-256 of the regions part with sorted keys, so key order does not count as a change. */
function contentHash(regions: AdvisorLayer['regions']): string {
  const sorted = Object.keys(regions)
    .sort()
    .map((region) => {
      const types = regions[region] ?? {};
      return [region, Object.keys(types).sort().map((t) => [t, types[t]?.r, types[t]?.s])];
    });
  return createHash('sha256').update(JSON.stringify(sorted)).digest('hex');
}

/** Downloads the Spot Advisor data. The layer is always rewritten; a history object only on a day the content changed. */
export async function runAdvisor(deps: Deps): Promise<JobResult> {
  const layer = parseAdvisor(await deps.fetchJson(ADVISOR_URL), deps.regions, deps.now());
  const prev = await readJsonGz<AdvisorLayer>(deps.objects, ADVISOR_LAYER_KEY);
  const changed = !prev || contentHash(prev.regions) !== contentHash(layer.regions);
  await writeJsonGz(deps.objects, ADVISOR_LAYER_KEY, layer);
  if (changed) await writeJsonGz(deps.objects, advisorHistoryKey(dayKey(layer.fetchedAt)), layer);
  await writeSnapshots(deps);
  return { count: Object.values(layer.regions).reduce((sum, types) => sum + Object.keys(types).length, 0) };
}
