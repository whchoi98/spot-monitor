import { HOME_REGION, isRegion } from '@spot-monitor/shared';
import type { ForecastSummary } from '@spot-monitor/shared';

export const EXPLAIN_PATH = '/api/forecast/explain';
/** Cards on one page of the forecast screen; "more" adds as many again. */
export const CARDS_PER_PAGE = 12;

/** The address of the forecast of one type in one Region, with its values always in the same order. */
export function forecastPath(type: string, region: string): string {
  return `/api/forecast?${new URLSearchParams({ type, region }).toString()}`;
}

/** The Region the forecast screen shows: the one in the address, or the home Region for none or one it does not know. */
export function forecastRegion(query: URLSearchParams): string {
  const region = query.get('region');
  return region != null && isRegion(region) ? region : HOME_REGION;
}

/**
 * Which types get a card: the type the address names first, then the watched types in their
 * order, as many as `shown`. `more` counts the ones that did not fit; `missing` names the ones
 * the Region does not offer, which get no card.
 */
export function cardTypes(o: { watch: readonly string[]; offered(type: string): boolean; focus: string | null; shown: number }): { cards: string[]; missing: string[]; more: number } {
  const all = [...new Set(o.focus ? [o.focus, ...o.watch] : o.watch)];
  const offered = all.filter((type) => o.offered(type));
  return { cards: offered.slice(0, o.shown), missing: all.filter((type) => !o.offered(type)), more: Math.max(0, offered.length - o.shown) };
}

/** The AZ a card opens on: the one the explanation recommends when the forecast has it, else the one with the lowest 24-hour median. */
export function defaultAz(summary: ForecastSummary): string | null {
  const price = summary.price;
  if (!price || price.azs.length === 0) return null;
  const recommended = summary.explanation?.recommendedAz;
  if (recommended && price.azs.some((az) => az.az === recommended)) return recommended;
  return price.lowestAz || null;
}
