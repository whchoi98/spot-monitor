/** One sample of a series: [epoch seconds (UTC), value]. */
export type SeriesPoint = [epochSec: number, value: number];

/** Index into INTERRUPTION_LABELS: the Spot Advisor interruption frequency range. */
export type Interruption = 0 | 1 | 2 | 3 | 4;
export const INTERRUPTION_LABELS = ['<5%', '5-10%', '10-15%', '15-20%', '>20%'] as const;

export interface GpuSpec {
  name: string;
  maker: string;
  count: number;
  memMiBEach: number;
  memMiBTotal: number;
}

export interface InstanceSpec {
  type: string;
  family: string;
  size: string;
  vcpu: number;
  memMiB: number;
  arch: Array<'arm64' | 'x86_64'>;
  gpu: GpuSpec | null;
}

export interface RegionCatalog {
  /** azId -> AZ name in this account */
  azs: Record<string, string>;
  /** type -> azIds that offer it */
  offerings: Record<string, string[]>;
  /** type -> On-Demand USD per hour (Linux) */
  onDemand: Record<string, number>;
}

export interface InstanceCatalog {
  builtAt: number;
  specs: Record<string, InstanceSpec>;
  regions: Record<string, RegionCatalog>;
}

export type ScoreState = 'active' | 'pending' | 'skipped';
export type ScoreSkipReason = 'fewer-than-3-sizes' | 'limit';

export interface ScoreConfigInfo {
  kind: 'type' | 'family';
  types: string[];
  state: ScoreState;
  reason: ScoreSkipReason | null;
}

export interface AzStatus {
  az: string;
  azId: string;
  spot: number | null;
  /** when this price took effect */
  spotAt: number | null;
  score: number | null;
  /** when this score was last collected */
  scoreAt: number | null;
  /**
   * The price in effect 24 hours and 7 days before the prices were collected. Null when this AZ had
   * no price then; absent in a snapshot written before these fields existed.
   */
  spot1d?: number | null;
  spot7d?: number | null;
}

export interface TypeStatus {
  type: string;
  od: number | null;
  interruption: Interruption | null;
  scoreConfigId: string | null;
  azs: AzStatus[];
  /**
   * The lowest price over the AZs at TREND_POINTS times, TREND_STEP_SEC apart, the last at the time
   * the prices were collected. Null where no AZ had a price; absent or empty without price history.
   */
  trend?: Array<number | null>;
}

export interface RegionSnapshot {
  region: string;
  builtAt: number;
  pricesAt: number | null;
  scoresAt: number | null;
  advisorAt: number | null;
  catalogAt: number;
  /** configId -> configuration, for this region */
  scoreConfigs: Record<string, ScoreConfigInfo>;
  types: TypeStatus[];
}
