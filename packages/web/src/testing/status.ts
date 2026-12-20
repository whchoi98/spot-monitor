import { parseType, type AzStatus, type GpuSpec, type InstanceCatalog, type InstanceSpec, type RegionSnapshot, type RegionSummary, type ScoreConfigInfo, type TypeStatus } from '@spot-monitor/shared';

export const L40S: GpuSpec = { name: 'L40S', maker: 'NVIDIA', count: 1, memMiBEach: 46068, memMiBTotal: 46068 };

export function spec(type: string, vcpu: number, memGiB: number, gpu: GpuSpec | null = null): InstanceSpec {
  const { family, size } = parseType(type);
  return { type, family, size, vcpu, memMiB: memGiB * 1024, arch: ['x86_64'], gpu };
}

export function catalogOf(specs: InstanceSpec[]): InstanceCatalog {
  return { builtAt: 1_797_675_600, specs: Object.fromEntries(specs.map((s) => [s.type, s])), regions: {} };
}

export function az(name: string, spot: number | null, score: number | null = null): AzStatus {
  return { az: name, azId: `${name}-id`, spot, spotAt: spot == null ? null : 1_797_675_000, score, scoreAt: score == null ? null : 1_797_675_100 };
}

export function typeStatus(type: string, azs: AzStatus[], more: Partial<TypeStatus> = {}): TypeStatus {
  return { type, od: 1, interruption: 0, scoreConfigId: null, azs, ...more };
}

export function snapshotOf(region: string, types: TypeStatus[], scoreConfigs: Record<string, ScoreConfigInfo> = {}, at = 1_797_675_600): RegionSnapshot {
  return { region, builtAt: at, pricesAt: at, scoresAt: at, advisorAt: at, catalogAt: at, scoreConfigs, types };
}

export const activeConfig = (kind: 'type' | 'family', types: string[]): ScoreConfigInfo => ({ kind, types, state: 'active', reason: null });

export function summaryOf(more: Partial<RegionSummary> = {}): RegionSummary {
  return {
    minSpot: 0.1234,
    minAz: 'us-east-1a',
    minAzId: 'use1-az1',
    minSpotAt: 1_797_675_000,
    minSpot1d: null,
    minSpot7d: null,
    change1dPct: null,
    change7dPct: null,
    trend: [],
    savingsPct: 60,
    score: 8,
    scoreAt: 1_797_675_100,
    scoreKind: 'type',
    scoreState: 'active',
    scoreReason: null,
    scoreBasis: [],
    interruption: 0,
    ...more,
  };
}
