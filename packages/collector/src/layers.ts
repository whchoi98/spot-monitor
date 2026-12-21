import type { Interruption, SeriesPoint } from '@spot-monitor/shared';

// Each job owns one layer file with its newest values. The snapshot is rebuilt from the layers,
// so two jobs never write the same object.

/** type -> AZ name -> price changes, ascending by the time they took effect */
export type PriceWindow = Record<string, Record<string, SeriesPoint[]>>;

export interface PricesLayer {
  region: string;
  updatedAt: number;
  /** type -> AZ name -> [time the price took effect, USD per hour] */
  latest: Record<string, Record<string, SeriesPoint>>;
  /**
   * The price changes of the last seven days and, for each series, the one before them. The snapshot
   * takes the earlier prices and the trend from it. Absent in a layer written before it existed and
   * after a backfill: the next prices run then reads seven days to fill it.
   */
  window?: PriceWindow;
}

export interface ScoresLayer {
  region: string;
  updatedAt: number;
  /** configId -> REGION_SCORE_KEY -> [time collected, score of the region]. A layer of the first scheme has AZ ids as keys. */
  latest: Record<string, Record<string, SeriesPoint>>;
}

export interface AdvisorLayer {
  fetchedAt: number;
  /** region -> type -> interruption range index and savings percent */
  regions: Record<string, Record<string, { r: Interruption; s: number }>>;
}
