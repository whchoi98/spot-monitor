import { REGIONS, sizeRank, type InstanceCatalog } from '@spot-monitor/shared';
import { ARCHS, parseKey } from './finder.js';

// What a selection becomes outside this app. No format names an AZ: an AZ name maps to a
// different AZ in each account, and Spot is asked for across several types and AZs.

const byName = new Intl.Collator('en', { numeric: true });

export interface Selected {
  /** the selected candidate keys the catalog knows, in the order they were selected */
  keys: string[];
  /** their types, each once: family, then size */
  types: string[];
  /** codes of their regions, each once, in the order of REGIONS */
  regions: string[];
  /**
   * The architectures of the types when no single one runs all of them, otherwise empty. One
   * launch template with one AMI cannot start such a selection.
   */
  mixedArch: string[];
}

/** Reads a selection from the address against the catalog: a type that is not in it is left out. */
export function selectedPairs(sel: string[], catalog: InstanceCatalog): Selected {
  const keys: string[] = [];
  const types = new Set<string>();
  const regions = new Set<string>();
  for (const key of sel) {
    const pair = parseKey(key);
    if (!pair || !Object.hasOwn(catalog.specs, pair.type)) continue;
    keys.push(key);
    types.add(pair.type);
    regions.add(pair.region.code);
  }
  const order = (type: string): [family: string, rank: number] => {
    const spec = catalog.specs[type];
    return [spec?.family ?? type, sizeRank(spec?.size ?? '')];
  };
  const archs = [...types].map((type) => catalog.specs[type]?.arch ?? []);
  const shared = ARCHS.some((arch) => archs.every((of) => of.includes(arch)));
  const mixedArch = shared ? [] : ARCHS.filter((arch) => archs.some((of) => of.includes(arch)));
  return {
    keys,
    mixedArch: mixedArch.length > 1 ? mixedArch : [],
    types: [...types].sort((a, b) => {
      const [fa, ra] = order(a);
      const [fb, rb] = order(b);
      return byName.compare(fa, fb) || ra - rb || byName.compare(a, b);
    }),
    regions: REGIONS.filter((r) => regions.has(r.code)).map((r) => r.code),
  };
}

/** Families for which a placement score request needs no third type: P, G, Trn and Inf. */
const SCORE_ANY_COUNT = /^(?:p|gr?|trn|inf)\d/;

/**
 * True when a placement score for these types would come back low for their number alone: AWS
 * asks for at least three types, except for the P, G, Trn and Inf families.
 */
export function fewTypes(types: string[]): boolean {
  const counted = types.filter((type) => !SCORE_ANY_COUNT.test(type));
  return counted.length > 0 && types.length < 3;
}

export function typeList(types: string[]): string {
  return types.join(',');
}

/** The `requirements` of a Karpenter NodePool (karpenter.sh/v1): Spot capacity and these instance types. */
export function karpenterRequirements(types: string[]): string {
  return [
    'requirements:',
    '  - key: karpenter.sh/capacity-type',
    '    operator: In',
    '    values: ["spot"]',
    '  - key: node.kubernetes.io/instance-type',
    '    operator: In',
    `    values: [${types.map((type) => `"${type}"`).join(', ')}]`,
  ].join('\n');
}

/** The `Overrides` of the launch template of an Auto Scaling group's MixedInstancesPolicy. */
export function asgOverrides(types: string[]): string {
  return ['"Overrides": [', types.map((type) => `  { "InstanceType": "${type}" }`).join(',\n'), ']'].join('\n');
}

/**
 * The AWS CLI command that asks for the placement score of these types for the capacity needed,
 * one score per AZ. It runs in the account of whoever copies it, which is where the answer counts.
 */
export function scoreCommand(o: { types: string[]; regions: string[]; cap: number }): string {
  return [
    'aws ec2 get-spot-placement-scores \\',
    `  --region ${o.regions[0] ?? ''} \\`,
    `  --instance-types ${o.types.join(' ')} \\`,
    `  --target-capacity ${o.cap} \\`,
    '  --target-capacity-unit-type units \\',
    '  --single-availability-zone \\',
    `  --region-names ${o.regions.join(' ')}`,
  ].join('\n');
}
