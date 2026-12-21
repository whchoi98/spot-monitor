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

/** The generation of a family: the first number after its leading letters ('m7g' 7, 'p6-b200' 6). Null when the name has none there ('u-6tb1'). */
export function generationOf(family: string): number | null {
  const m = /^[a-z]+(\d+)/.exec(family);
  return m ? Number(m[1]) : null;
}

/** The newest generations that placement score collection leaves out: G4 among the GPU types (g4dn), 5 among the others (m5, t4g). */
export const OLD_GPU_GENERATION = 4;
export const OLD_GENERAL_GENERATION = 5;
/** The GPU rule names the G family; P and the other GPU families are collected whatever their generation. */
const G_FAMILY = /^gr?\d/;

/** Whether placement scores leave the family out for its age. A family whose generation cannot be read is kept. */
export function isOldGeneration(family: string, gpu: boolean): boolean {
  const generation = generationOf(family);
  if (generation == null) return false;
  return gpu ? G_FAMILY.test(family) && generation <= OLD_GPU_GENERATION : generation <= OLD_GENERAL_GENERATION;
}

export function scoreConfigIdFor(spec: Pick<InstanceSpec, 'type' | 'family' | 'gpu'>): string {
  return isGpuType(spec) ? `t:${spec.type}` : `f:${spec.family}`;
}
