import { HOME_REGION, REGIONS } from '@spot-monitor/shared';

/** The type whose forecast this screen explains the model with: a GPU type with a price that moves. */
export const EXAMPLE_TYPE = 'g6e.4xlarge';
export const EXAMPLE_REGION = HOME_REGION;
export const exampleRegionName = (lang: 'ko' | 'en'): string => REGIONS.find((r) => r.code === EXAMPLE_REGION)?.[lang] ?? EXAMPLE_REGION;
