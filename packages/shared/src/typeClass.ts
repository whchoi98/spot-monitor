/** The AWS instance classes, in the order the console lists them; "other" holds what the table below does not know. */
export const TYPE_CLASSES = ['general', 'compute', 'memory', 'storage', 'accelerated', 'hpc', 'other'] as const;
export type TypeClass = (typeof TYPE_CLASSES)[number];

/** Family letters before the generation number -> class. */
const BY_PREFIX: Record<string, TypeClass> = {
  a: 'general', m: 'general', t: 'general', mac: 'general',
  c: 'compute',
  r: 'memory', x: 'memory', z: 'memory', u: 'memory',
  d: 'storage', h: 'storage', i: 'storage', im: 'storage', is: 'storage',
  dl: 'accelerated', f: 'accelerated', g: 'accelerated', inf: 'accelerated', p: 'accelerated', trn: 'accelerated', vt: 'accelerated',
  hpc: 'hpc',
};

/** The class of an instance family such as `m7g` or `u-6tb1`. A family this table does not know is "other". */
export function typeClass(family: string): TypeClass {
  const prefix = /^[a-z]+/.exec(family)?.[0];
  return (prefix === undefined ? undefined : BY_PREFIX[prefix]) ?? 'other';
}
