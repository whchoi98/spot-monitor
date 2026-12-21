import type { ChartTheme } from 'ztd-charts';
import type { ResolvedTheme } from './prefs.js';

const fonts = {
  fontFamily: "'Pretendard', 'Apple SD Gothic Neo', 'Malgun Gothic', system-ui, sans-serif",
  monoFamily: "'JetBrains Mono', ui-monospace, 'SF Mono', Menlo, Consolas, 'Pretendard', monospace",
  radius: 8,
  radiusCode: 6,
  radiusMark: 0,
};

/*
 * The chart colors are the colors of styles/tokens.css; chartTheme.test.ts keeps the two in step.
 * A chart colors the highlighted series with the accent and the others with neutralStrong, so that
 * gray sits clearly lighter (light theme) or darker (dark theme) than the accent and still reads on the panel.
 */
const THEMES: Record<ResolvedTheme, Partial<ChartTheme>> = {
  light: {
    ...fonts,
    bg: '#EEF1F6',
    panel: '#FFFFFF',
    ink: '#111827',
    muted: '#4B5565',
    dim: '#AEB7C4',
    accent: '#97600B',
    accentText: '#97600B',
    onAccent: '#FFFFFF',
    accent2: '#7A5200',
    accent3: '#1A7D54',
    onInk: '#FFFFFF',
    line: '#D9DEE7',
    line2: '#F4F6FA',
    neutral: '#7A8BA6',
    neutralStrong: '#8590A3',
    onNeutralStrong: '#FFFFFF',
    neutralSoft: '#F4F6FA',
    lift: '#F4F6FA',
    tint: '#FBEFD9',
  },
  dark: {
    ...fonts,
    bg: '#0B0E14',
    panel: '#11151D',
    ink: '#E8ECF2',
    muted: '#A6AFC0',
    dim: '#3A4458',
    accent: '#F2A93B',
    accentText: '#F2A93B',
    onAccent: '#1A1206',
    accent2: '#E0B341',
    accent3: '#2FB37A',
    onInk: '#0B0E14',
    line: '#1E2533',
    line2: '#171C26',
    neutral: '#56688C',
    neutralStrong: '#7C8799',
    onNeutralStrong: '#0B0E14',
    neutralSoft: '#171C26',
    lift: '#171C26',
    tint: '#2A2113',
  },
};

/** The tokens every chart of the app is drawn with, for the theme on screen. The same object each time. */
export function chartTheme(theme: ResolvedTheme): Partial<ChartTheme> {
  return THEMES[theme];
}

/**
 * For the `highlight` of a chart that should mark nothing: left alone, a chart marks its largest
 * value (a Heatmap outlines one cell, a dumbbell colors one row), which says something the screen
 * does not mean. One array for every chart, so a render does not hand the chart a new one.
 */
export const NO_HIGHLIGHT: readonly string[] = [];

/** A price on an axis: the zero of the axis is "0", not "0.0000". */
export function axisUsd(format: (value: number) => string): (value: number) => string {
  return (value) => (value === 0 ? '0' : format(value));
}

export interface DirectionColors {
  up: string;
  down: string;
  flat: string;
}

/** --up, --down and --text-muted of tokens.css: a chart cannot read a CSS variable for its line color. */
const DIRECTIONS: Record<ResolvedTheme, DirectionColors> = {
  light: { up: '#D4212F', down: '#2067D0', flat: '#4B5565' },
  dark: { up: '#F5495E', down: '#4391FF', flat: '#A6AFC0' },
};

/** The line colors of a price that rose, fell or stayed, for the theme on screen. */
export function directionColors(theme: ResolvedTheme): DirectionColors {
  return DIRECTIONS[theme];
}
