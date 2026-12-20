import { describe, expect, it } from 'vitest';
import { TYPE_CLASSES, typeClass } from './typeClass.js';

describe('typeClass', () => {
  it('maps a family to its AWS instance class by the letters before the generation', () => {
    const cases: Record<string, string> = {
      m7g: 'general', t4g: 'general', a1: 'general', mac2: 'general',
      c6g: 'compute', c7gn: 'compute',
      r7g: 'memory', x2idn: 'memory', z1d: 'memory', 'u-6tb1': 'memory', 'u7i-12tb': 'memory',
      i4i: 'storage', im4gn: 'storage', is4gen: 'storage', d3en: 'storage', h1: 'storage',
      g6e: 'accelerated', p5: 'accelerated', inf2: 'accelerated', trn1: 'accelerated', dl1: 'accelerated', vt1: 'accelerated', f2: 'accelerated',
      hpc7g: 'hpc',
    };
    for (const [family, cls] of Object.entries(cases)) expect([family, typeClass(family)]).toEqual([family, cls]);
  });
  it('puts a family it does not know in "other" instead of guessing', () => {
    expect(typeClass('zz9')).toBe('other');
    expect(typeClass('')).toBe('other');
    expect(typeClass('7')).toBe('other');
  });
  it('lists every class once, "other" last', () => {
    expect(new Set(TYPE_CLASSES).size).toBe(TYPE_CLASSES.length);
    expect(TYPE_CLASSES.at(-1)).toBe('other');
  });
});
