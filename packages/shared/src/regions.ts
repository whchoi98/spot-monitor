import data from './config/regions.json' with { type: 'json' };

export interface RegionInfo {
  code: string;
  short: string;
  ko: string;
  en: string;
}

/** The target regions, in display order. regions.json is the only place they are listed. */
export const REGIONS: readonly RegionInfo[] = data.regions;

/** The region the app itself runs in (cluster, table, bucket, Bedrock). */
export const HOME_REGION: string = data.homeRegion;

/** The region whose endpoint serves the Price List API. */
export const PRICING_REGION: string = data.pricingEndpointRegion;

export function isRegion(code: string): boolean {
  return REGIONS.some((r) => r.code === code);
}

export function regionByShort(short: string): RegionInfo | undefined {
  return REGIONS.find((r) => r.short === short);
}
