import { changePct } from './change.js';
import type { Interruption, RegionSnapshot, ScoreSkipReason, ScoreState, TypeStatus } from './types.js';

/** Discount from On-Demand in whole percent. Null when either price is missing or On-Demand is not positive. */
export function savingsPct(od: number | null, spot: number | null): number | null {
  if (od == null || spot == null || !Number.isFinite(od) || !Number.isFinite(spot) || od <= 0) return null;
  return Math.round((1 - spot / od) * 100);
}

export interface RegionSummary {
  minSpot: number | null;
  minAz: string | null;
  minAzId: string | null;
  minSpotAt: number | null;
  /** the cheapest AZ 24 hours and 7 days before the prices were collected; it may be another AZ than now */
  minSpot1d: number | null;
  minSpot7d: number | null;
  /** change of the cheapest price in percent; null when a price is missing, never 0 */
  change1dPct: number | null;
  change7dPct: number | null;
  /** see TypeStatus.trend; empty when the snapshot has none */
  trend: Array<number | null>;
  savingsPct: number | null;
  /** placement score of the region; for a snapshot of the first scheme, the highest score over its AZs */
  score: number | null;
  scoreAt: number | null;
  scoreKind: 'type' | 'family' | null;
  scoreState: ScoreState | null;
  scoreReason: ScoreSkipReason | null;
  /** the instance types the score request named */
  scoreBasis: string[];
  interruption: Interruption | null;
}

/** The lowest finite value of one field over the AZs, or null when no AZ has one. */
function lowest(azs: TypeStatus['azs'], field: 'spot1d' | 'spot7d'): number | null {
  let min: number | null = null;
  for (const az of azs) {
    const v = az[field];
    if (v == null || !Number.isFinite(v)) continue;
    if (min === null || v < min) min = v;
  }
  return min;
}

/** One row cell group: the cheapest AZ and the score of a type in one region. */
export function summarize(t: TypeStatus, scoreConfigs: RegionSnapshot['scoreConfigs']): RegionSummary {
  let cheapest: TypeStatus['azs'][number] | null = null;
  for (const az of t.azs) {
    if (az.spot == null || !Number.isFinite(az.spot)) continue;
    if (cheapest === null || az.spot < (cheapest.spot as number)) cheapest = az;
  }

  const config = t.scoreConfigId == null ? undefined : scoreConfigs[t.scoreConfigId];
  let score: number | null = null;
  let scoreAt: number | null = null;
  if (config?.state === 'active') {
    if (t.score !== undefined) {
      if (t.score !== null && Number.isFinite(t.score)) {
        score = t.score;
        scoreAt = t.scoreAt ?? null;
      }
    } else {
      // a snapshot written before region scores: the best of the AZ scores it holds
      for (const az of t.azs) {
        if (az.score == null || !Number.isFinite(az.score)) continue;
        if (score === null || az.score > score) {
          score = az.score;
          scoreAt = az.scoreAt;
        }
      }
    }
  }

  const minSpot = cheapest?.spot ?? null;
  const minSpot1d = lowest(t.azs, 'spot1d');
  const minSpot7d = lowest(t.azs, 'spot7d');

  return {
    minSpot,
    minAz: cheapest?.az ?? null,
    minAzId: cheapest?.azId ?? null,
    minSpotAt: cheapest?.spotAt ?? null,
    minSpot1d,
    minSpot7d,
    change1dPct: changePct(minSpot, minSpot1d),
    change7dPct: changePct(minSpot, minSpot7d),
    trend: t.trend ?? [],
    savingsPct: savingsPct(t.od, cheapest?.spot ?? null),
    score,
    scoreAt,
    scoreKind: config?.kind ?? null,
    scoreState: config?.state ?? null,
    scoreReason: config?.reason ?? null,
    scoreBasis: config?.types ?? [],
    interruption: t.interruption,
  };
}
