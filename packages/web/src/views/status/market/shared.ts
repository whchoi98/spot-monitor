import type { MessageKey } from '@spot-monitor/shared';
import type { Prefs } from '../../../app/prefs.js';
import type { ChangePeriod, TypeQuote } from '../market.js';

/** The types of one kind in one region, or null while the snapshot of the region has not arrived. */
export type Quotes = TypeQuote[] | null;

export interface MarketPanelProps {
  quotes: Quotes;
  /** what the changes are measured over; named next to the title */
  period: ChangePeriod;
  /** what the region is waiting for, shown while `quotes` is null */
  pending?: string | undefined;
}

const PERIOD_LABEL: Record<ChangePeriod, MessageKey> = { '1d': 'tools.period.1d', '7d': 'tools.period.7d' };

export function periodLabel(period: ChangePeriod, t: Prefs['t']): string {
  return t(PERIOD_LABEL[period]);
}

/**
 * Why a panel has no figures to show, in words; null when it has. A panel never fills the gap
 * with a zero: "no type rose" and "nothing to compare with" are different things.
 */
export function reasonOf(quotes: Quotes, pending: string | undefined, t: Prefs['t']): string | null {
  if (quotes == null) return pending ?? t('status.loading');
  if (quotes.length === 0) return t('market.noTypes');
  if (quotes.every((q) => q.change == null)) return t('change.none');
  return null;
}
