import { parseType, sizeRank, type MessageKey, type RegionSummary } from '@spot-monitor/shared';
import type { Prefs } from '../../app/prefs.js';

export const finite = (value: number | null | undefined): value is number => value != null && Number.isFinite(value);

/** 'm7g medium' and 'xlarge' for the types a family score was asked for, smallest and largest. */
export function basisRange(types: string[]): { first: string; last: string } | null {
  const sizes = types.map((type) => parseType(type)).sort((a, b) => sizeRank(a.size) - sizeRank(b.size));
  const first = sizes[0];
  const last = sizes[sizes.length - 1];
  return first && last ? { first: `${first.family} ${first.size}`, last: last.size } : null;
}

const SKIP_REASON: Record<NonNullable<RegionSummary['scoreReason']>, MessageKey> = {
  'fewer-than-3-sizes': 'status.scoreReason.fewerThan3',
  limit: 'status.scoreReason.limit',
};

/**
 * Why a type has no score in a region, as the state and its reason in words. Null when the score
 * is collected. A type that no score request names yet reads like one that waits for its turn.
 */
export function scoreGap(s: Pick<RegionSummary, 'scoreState' | 'scoreReason'>, t: Prefs['t']): { state: string; reason: string } | null {
  if (s.scoreState === 'active') return null;
  if (s.scoreState === 'skipped') return { state: t('status.scoreNotCollected'), reason: t(SKIP_REASON[s.scoreReason ?? 'limit']) };
  if (s.scoreState === 'pending') return { state: t('status.scorePending'), reason: t('status.scorePendingNote') };
  return { state: t('status.scoreNotCollected'), reason: t('status.scorePendingNote') };
}
