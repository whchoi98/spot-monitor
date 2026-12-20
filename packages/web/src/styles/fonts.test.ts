import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { en, ko, REGIONS } from '@spot-monitor/shared';
import base from './base.css?raw';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', '..');
const script = readFileSync(join(ROOT, 'scripts', 'build-fonts.sh'), 'utf8');

/** The code points a `name='U+0020-007E,U+00A0'` line of the build script lists. */
function ranges(name: string): Array<[number, number]> {
  const list = new RegExp(`^${name}='([^']+)'`, 'm').exec(script)?.[1];
  if (!list) throw new Error(`no ${name} in scripts/build-fonts.sh`);
  return list.split(',').map((part) => {
    const [from = '', to = from] = part.replace('U+', '').split('-');
    return [Number.parseInt(from, 16), Number.parseInt(to, 16)];
  });
}
const within = (list: Array<[number, number]>, code: number) => list.some(([from, to]) => code >= from && code <= to);

/** The 2,350 Hangul syllables of KS X 1001: rows 0xB0 to 0xC8 of EUC-KR. */
const KS_X_1001 = (() => {
  const decoder = new TextDecoder('euc-kr');
  const set = new Set<string>();
  for (let row = 0xb0; row <= 0xc8; row++) for (let cell = 0xa1; cell <= 0xfe; cell++) set.add(decoder.decode(new Uint8Array([row, cell])));
  return set;
})();

const uiText = [...Object.values(ko), ...Object.values(en), ...REGIONS.flatMap((r) => Object.values(r).filter((v) => typeof v === 'string'))].join('');

describe('web fonts', () => {
  it('holds every character the UI strings use: no word falls back to a system font part way', () => {
    const text = ranges('text_ranges');
    const missing = new Set<string>();
    for (const ch of uiText) {
      const code = ch.codePointAt(0)!;
      const isSyllable = code >= 0xac00 && code <= 0xd7a3;
      if (isSyllable ? !KS_X_1001.has(ch) : !within(text, code)) missing.add(ch);
    }
    expect([...missing]).toEqual([]);
  });
  it('has the 2,350 syllables of KS X 1001 in its list', () => {
    expect(KS_X_1001.size).toBe(2350);
    expect(script).toContain("decode('euc-kr')");
  });
  it('keeps digits, the signs of a change and the units in the monospace font', () => {
    const mono = ranges('mono_ranges');
    for (const ch of '0123456789+%.,:$-−×°…– ') expect([ch, within(mono, ch.codePointAt(0)!)]).toEqual([ch, true]);
  });
  it('declares two weights of each family, from files that exist', () => {
    const faces = [...base.matchAll(/@font-face\s*\{([^}]*)\}/g)].map((m) => ({
      family: /font-family:\s*'([^']+)'/.exec(m[1] ?? '')?.[1],
      weight: /font-weight:\s*(\d+)/.exec(m[1] ?? '')?.[1],
      file: /url\('\.\.\/assets\/fonts\/([^']+)'\)/.exec(m[1] ?? '')?.[1],
    }));
    expect(faces).toEqual([
      { family: 'Pretendard', weight: '400', file: 'text-regular.woff2' },
      { family: 'Pretendard', weight: '600', file: 'text-semibold.woff2' },
      { family: 'JetBrains Mono', weight: '400', file: 'mono-regular.woff2' },
      { family: 'JetBrains Mono', weight: '600', file: 'mono-semibold.woff2' },
    ]);
    const dir = join(ROOT, 'packages', 'web', 'src', 'assets', 'fonts');
    for (const face of faces) expect(readFileSync(join(dir, face.file!)).subarray(0, 4).toString('latin1')).toBe('wOF2');
  });
  it('uses no weight the fonts do not have', () => {
    expect(base).not.toMatch(/font-weight:\s*(?:700|bold)/);
  });
});
