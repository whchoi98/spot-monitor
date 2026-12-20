import type { InstanceSpec } from './types.js';

export function parseType(type: string): { family: string; size: string } {
  const dot = type.lastIndexOf('.');
  if (dot < 0) return { family: type, size: '' };
  return { family: type.slice(0, dot), size: type.slice(dot + 1) };
}

const NAMED_SIZES: Record<string, number> = { nano: 0, micro: 1, small: 2, medium: 3, large: 4, xlarge: 5 };

/** Sort key for instance sizes: nano 0 ... xlarge 5, Nxlarge 5+N, metal 1000, metal-NNxl 1000+NN. */
export function sizeRank(size: string): number {
  const named = NAMED_SIZES[size];
  if (named !== undefined) return named;
  const xl = /^(\d+)xlarge$/.exec(size);
  if (xl) return 5 + Number(xl[1]);
  if (size === 'metal') return 1000;
  const metal = /^metal-(\d+)xl$/.exec(size);
  if (metal) return 1000 + Number(metal[1]);
  return 900;
}

/** GPU types get one placement score configuration each; P and G families count even without GpuInfo. */
export function isGpuType(spec: Pick<InstanceSpec, 'family' | 'gpu'>): boolean {
  return spec.gpu != null || /^[pg]\d/.test(spec.family);
}

export function scoreConfigIdFor(spec: Pick<InstanceSpec, 'type' | 'family' | 'gpu'>): string {
  return isGpuType(spec) ? `t:${spec.type}` : `f:${spec.family}`;
}
