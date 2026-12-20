// How likely a Spot instance is to run for some hours without an interruption. AWS publishes no
// such figure: this is an estimate from the Spot Advisor band, the share of instances of a type
// that were interrupted in the trailing month.

/** The run times the finder offers, in hours. */
export const SURVIVAL_HOURS = [1, 6, 24, 72, 168, 720] as const;
export type SurvivalHours = (typeof SURVIVAL_HOURS)[number];

/** The month the Spot Advisor band is measured over, in hours. */
const MONTH_HOURS = 720;
/** The monthly interruption share of each band (INTERRUPTION_LABELS): lowest and highest. */
const BANDS: ReadonlyArray<readonly [lo: number, hi: number]> = [
  [0, 0.05],
  [0.05, 0.1],
  [0.1, 0.15],
  [0.15, 0.2],
  [0.2, 1],
];

/**
 * The probability (0 to 1) of running `hours` without an interruption, as a range: interruptions
 * are taken to arrive at the same rate through the month, so a share p of the month becomes
 * (1 - p) ^ (hours / 720). Null without a band or with a run time that is not positive.
 */
export function survivalRange(band: number | null, hours: number): { min: number; max: number } | null {
  if (band == null || !Number.isInteger(band) || !(hours > 0)) return null;
  const range = BANDS[band];
  if (!range) return null;
  const power = hours / MONTH_HOURS;
  return { min: (1 - range[1]) ** power, max: (1 - range[0]) ** power };
}

export interface SurvivalText {
  /** 'atLeast' reads "a% or more", 'atMost' "a% or less", 'between' "a to b%" */
  kind: 'atLeast' | 'between' | 'atMost';
  a: string;
  b?: string;
}

// what floating point adds to a value that is exactly on a step, such as 95
const SLACK = 1e-9;

/**
 * The range in percent, as the screen says it: two decimals for less than a day, one otherwise.
 * "At least" rounds down and "at most" rounds up, so the sentence never claims more than the
 * formula gives; the two ends of a middle band are rounded to the nearest step.
 */
export function survivalText(band: number | null, hours: number): SurvivalText | null {
  const range = survivalRange(band, hours);
  if (!range) return null;
  const digits = hours < 24 ? 2 : 1;
  const steps = 10 ** digits;
  const text = (value: number): string => (value / steps).toFixed(digits);
  const lowest = range.min * 100 * steps;
  const highest = range.max * 100 * steps;
  if (band === 0) return { kind: 'atLeast', a: text(Math.floor(lowest + SLACK)) };
  if (band === BANDS.length - 1) return { kind: 'atMost', a: text(Math.ceil(highest - SLACK)) };
  return { kind: 'between', a: text(Math.round(lowest)), b: text(Math.round(highest)) };
}
