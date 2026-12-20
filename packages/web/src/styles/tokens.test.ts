import { describe, expect, it } from 'vitest';
import css from './tokens.css?raw';

function themeVars(theme: 'light' | 'dark'): Record<string, string> {
  const block = new RegExp(`html\\[data-theme="${theme}"\\]\\s*\\{([^}]*)\\}`).exec(css)?.[1];
  if (!block) throw new Error(`no ${theme} block in tokens.css`);
  return Object.fromEntries([...block.matchAll(/(--[\w-]+)\s*:\s*([^;]+);/g)].map((m) => [m[1], (m[2] ?? '').trim()]));
}
function luminance(hex: string): number {
  const m = /^#([0-9a-f]{6})$/i.exec(hex);
  if (!m?.[1]) throw new Error(`not a 6-digit hex color: ${hex}`);
  const [r = 0, g = 0, b = 0] = [0, 2, 4].map((i) => Number.parseInt(m[1]!.slice(i, i + 2), 16) / 255);
  const lin = (c: number) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
}
function contrast(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number];
  return (hi + 0.05) / (lo + 0.05);
}

/** Hue in degrees, 0 to 360. */
function hue(hex: string): number {
  const [r, g, b] = [1, 3, 5].map((i) => Number.parseInt(hex.slice(i, i + 2), 16) / 255) as [number, number, number];
  const max = Math.max(r, g, b);
  const d = max - Math.min(r, g, b);
  if (d === 0) return 0;
  const h = max === r ? ((g - b) / d) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return (h * 60 + 360) % 360;
}

describe.each(['light', 'dark'] as const)('tokens.css, %s theme', (theme) => {
  const v = themeVars(theme);
  const pairs: Array<[string, string]> = [
    ['--text', '--bg'], ['--text-muted', '--bg'], ['--accent', '--bg'], ['--on-accent', '--accent'], ['--danger', '--bg'],
    ['--text', '--surface'], ['--text-muted', '--surface'], ['--accent', '--surface'], ['--danger', '--surface'],
    ['--text', '--surface-2'], ['--text-muted', '--surface-2'], ['--text', '--accent-weak'], ['--accent', '--accent-weak'], ['--accent-strong', '--accent-weak'], ['--text-muted', '--accent-weak'],
    ['--warn', '--surface'], ['--ok', '--surface'], ['--warn', '--bg'], ['--ok', '--bg'],
    ['--warn', '--surface-2'], ['--ok', '--surface-2'], ['--danger', '--surface-2'],
    // a rising or falling price is text in a table cell, on a hovered row and on the selected row
    ['--up', '--bg'], ['--up', '--surface'], ['--up', '--surface-2'], ['--up', '--accent-weak'],
    ['--down', '--bg'], ['--down', '--surface'], ['--down', '--surface-2'], ['--down', '--accent-weak'],
  ];
  it.each(pairs)('%s on %s has a contrast of at least 4.5', (fg, bg) => {
    expect(v[fg], fg).toBeDefined();
    expect(v[bg], bg).toBeDefined();
    expect(contrast(v[fg]!, v[bg]!)).toBeGreaterThanOrEqual(4.5);
  });
  it('gives a control border a contrast of at least 3 against the surface', () => {
    expect(contrast(v['--border-strong']!, v['--surface']!)).toBeGreaterThanOrEqual(3);
  });
  it('shows a rising price in red and a falling one in blue, as Korean market screens do', () => {
    const up = hue(v['--up']!);
    const down = hue(v['--down']!);
    expect(up >= 340 || up <= 15, `--up hue ${up}`).toBe(true);
    expect(down >= 200 && down <= 235, `--down hue ${down}`).toBe(true);
  });
});

describe('tokens.css', () => {
  it('defines the same color tokens in both themes', () => {
    expect(Object.keys(themeVars('dark')).sort()).toEqual(Object.keys(themeVars('light')).sort());
  });
  it('has no purple accent', () => {
    for (const theme of ['light', 'dark'] as const) {
      const hex = themeVars(theme)['--accent']!;
      const [r, g, b] = [1, 3, 5].map((i) => Number.parseInt(hex.slice(i, i + 2), 16)) as [number, number, number];
      expect(r > g && b > g, `${theme} accent ${hex}`).toBe(false);
    }
  });
  it('is dark before any script has set a theme', () => {
    expect(css).toMatch(/html,\s*html\[data-theme="dark"\]\s*\{/);
    expect(css).not.toMatch(/html,\s*html\[data-theme="light"\]/);
  });
  it('sets body text in Pretendard and figures in JetBrains Mono', () => {
    expect(css).toMatch(/--font-sans:\s*'Pretendard'/);
    expect(css).toMatch(/--font-mono:\s*'JetBrains Mono'/);
  });
  it('sets the table row height and the content width', () => {
    expect(css).toMatch(/--row-h:\s*36px/);
    expect(css).toMatch(/--content-max:\s*1760px/);
  });
});
