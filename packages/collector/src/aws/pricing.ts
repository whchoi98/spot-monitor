import { GetProductsCommand, PricingClient } from '@aws-sdk/client-pricing';
import { PRICING_REGION } from '@spot-monitor/shared';
import type { PricingApi } from '../deps.js';

interface PriceListItem {
  product?: { attributes?: { instanceType?: string } };
  terms?: { OnDemand?: Record<string, { priceDimensions?: Record<string, { unit?: string; pricePerUnit?: { USD?: string } }> }> };
}

/** Reads one Price List item (a JSON string). Null when it has no positive hourly USD price. */
export function parseOnDemandPrice(priceListItem: string): { type: string; usdPerHour: number } | null {
  let item: PriceListItem;
  try {
    item = JSON.parse(priceListItem) as PriceListItem;
  } catch {
    return null;
  }
  const type = item.product?.attributes?.instanceType;
  if (!type) return null;
  for (const term of Object.values(item.terms?.OnDemand ?? {})) {
    for (const dim of Object.values(term.priceDimensions ?? {})) {
      const usd = Number(dim.pricePerUnit?.USD);
      if (dim.unit === 'Hrs' && Number.isFinite(usd) && usd > 0) return { type, usdPerHour: usd };
    }
  }
  return null;
}

const term = (Field: string, Value: string) => ({ Type: 'TERM_MATCH' as const, Field, Value });

export function makePricingApi(): PricingApi {
  const client = new PricingClient({ region: PRICING_REGION, retryMode: 'adaptive', maxAttempts: 5 });
  return {
    async onDemandLinux(region) {
      const out: Record<string, number> = {};
      let token: string | undefined;
      do {
        const res = await client.send(
          new GetProductsCommand({
            ServiceCode: 'AmazonEC2',
            Filters: [
              term('regionCode', region),
              term('operatingSystem', 'Linux'),
              term('tenancy', 'Shared'),
              term('preInstalledSw', 'NA'),
              term('capacitystatus', 'Used'),
              term('marketoption', 'OnDemand'),
            ],
            MaxResults: 100,
            NextToken: token,
          }),
        );
        // Each item is a JSON document that the SDK hands over as a String object.
        for (const raw of res.PriceList ?? []) {
          const parsed = parseOnDemandPrice(String(raw));
          if (parsed && out[parsed.type] === undefined) out[parsed.type] = parsed.usdPerHour;
        }
        token = res.NextToken || undefined;
      } while (token);
      return out;
    },
  };
}
