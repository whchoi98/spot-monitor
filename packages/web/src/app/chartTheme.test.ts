import { describe, expect, it } from 'vitest';
import css from '../styles/tokens.css?raw';
import { chartTheme, directionColors } from './chartTheme.js';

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

describe.each(['light', 'dark'] as const)('chartTheme, %s', (name) => {
  const theme = chartTheme(name);
  const v = themeVars(name);

  it('takes its surfaces, text and accent from tokens.css', () => {
    expect(theme).toMatchObject({
      bg: v['--bg'],
      panel: v['--surface'],
      ink: v['--text'],
      muted: v['--text-muted'],
      accent: v['--accent'],
      accentText: v['--accent'],
      onAccent: v['--on-accent'],
      line: v['--border'],
      lift: v['--surface-2'],
      tint: v['--accent-weak'],
      neutralStrong: v['--chart-muted'],
    });
  });

  it('draws every line so that it can be told from the panel', () => {
    for (const token of ['accent', 'neutralStrong', 'neutral'] as const) {
      expect(contrast(theme[token]!, theme.panel!), token).toBeGreaterThanOrEqual(3);
    }
  });

  it('keeps the highlighted line apart from the other lines', () => {
    expect(contrast(theme.accent!, theme.neutralStrong!)).toBeGreaterThanOrEqual(1.25);
  });

  it('uses the fonts of the app and square marks', () => {
    expect(theme.fontFamily).toMatch(/^'Pretendard'/);
    expect(theme.monoFamily).toMatch(/^'JetBrains Mono'/);
    expect(theme.radiusMark).toBe(0);
  });

  it('takes the colors of a rising, a falling and an unchanged price from tokens.css', () => {
    expect(directionColors(name)).toEqual({ up: v['--up'], down: v['--down'], flat: v['--text-muted'] });
  });
});
