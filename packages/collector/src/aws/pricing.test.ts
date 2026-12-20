import { GetProductsCommand, PricingClient } from '@aws-sdk/client-pricing';
import { mockClient } from 'aws-sdk-client-mock';
import { beforeEach, describe, expect, it } from 'vitest';
import { fixture } from '../testing/fakes.js';
import { makePricingApi } from './pricing.js';

const pricing = mockClient(PricingClient);
const items = fixture<{ PriceList: string[] }>('pricing/get-products.json').PriceList;

beforeEach(() => pricing.reset());

describe('makePricingApi', () => {
  it('reads items that the SDK returns as String objects and follows NextToken', async () => {
    // The SDK wraps each price list item in a String object (typeof 'object'), not a primitive.
    pricing
      .on(GetProductsCommand)
      // eslint-disable-next-line no-new-wrappers
      .resolvesOnce({ PriceList: [new String(items[0]) as unknown as string], NextToken: 'n1' })
      .resolves({ PriceList: [items[1]!] });
    const prices = await makePricingApi().onDemandLinux('ap-northeast-2');
    expect(Object.keys(prices).sort()).toEqual(['c6g.large', 'm7g.large']);
    expect(prices['c6g.large']).toBe(0.077);
    const calls = pricing.commandCalls(GetProductsCommand);
    expect(calls.length).toBe(2);
    expect(calls[0]!.args[0].input.Filters).toContainEqual({ Type: 'TERM_MATCH', Field: 'regionCode', Value: 'ap-northeast-2' });
    expect(calls[1]!.args[0].input.NextToken).toBe('n1');
  });
});
