import type { GpuSpec } from './types.js';

/** USD per hour with more decimals for smaller prices; '-' when the value is missing. */
export function formatUsd(v: number | null): string {
  if (v == null || !Number.isFinite(v)) return '-';
  const abs = Math.abs(v);
  const digits = abs >= 100 ? 1 : abs >= 10 ? 2 : abs >= 1 ? 3 : 4;
  return v.toFixed(digits);
}

/** MiB as GiB with up to one decimal and no trailing .0. */
export function formatGiB(memMiB: number): string {
  return String(Math.round((memMiB / 1024) * 10) / 10);
}

export function formatGpu(g: GpuSpec | null): string {
  if (g == null) return '-';
  return `${g.name} x${g.count}, ${formatGiB(g.memMiBTotal)} GiB`;
}
