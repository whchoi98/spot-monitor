import { expect, test, type Locator, type Page } from '@playwright/test';
import { HOME_REGION, REGIONS } from '@spot-monitor/shared';
import { msg, option, scrollsSideways } from './helpers.js';

// The forecasts of scripts/make-dev-data.mjs: a model that repeats the last value, and an
// explanation put together without a model. g6e.4xlarge has 15 days of score history and an
// explanation in the home Region, g5.12xlarge 2 days of score history, m7g.large no explanation there.
const OTHER_REGION = REGIONS.find((region) => region.code !== HOME_REGION)?.code ?? '';

const card = (page: Page, type: string): Locator => page.locator(`[data-card="${type}"]`);
const mid = (within: Locator, part: 'price' | 'score', horizon: '24h' | '7d'): Locator => within.locator(`[data-${part}] [data-horizon="${horizon}"] [data-mid]`);
const azSelect = (within: Locator): Locator => within.locator('[data-price] select');

/** Puts types on the watchlist before the app starts, the way a returning visitor has them. */
async function watch(page: Page, types: string[]): Promise<void> {
  await page.addInitScript((list) => localStorage.setItem('sm.watch', JSON.stringify(list)), types);
}

test('a type that is starred on the status screen gets a card on the forecast screen', async ({ page }) => {
  await page.goto('/forecast');
  await expect(page.locator('[data-view="forecast"] [data-empty]')).toContainText(msg('ko', 'forecast.empty'));
  await expect(page.locator('[data-card]')).toHaveCount(0);

  await page.locator('[data-empty] a').click();
  await page.locator('tr[data-type="m7g.large"] td[data-col="star"] button').click();
  await page.getByRole('navigation', { name: msg('ko', 'nav.label') }).getByRole('link', { name: msg('ko', 'nav.forecast'), exact: true }).click();

  await expect(page).toHaveURL(/\/forecast$/);
  const found = card(page, 'm7g.large');
  await expect(found.locator('[data-head]')).toContainText(msg('ko', 'forecast.allEstimates'));
  await expect(mid(found, 'price', '24h')).not.toHaveText('-');
  await expect(mid(found, 'price', '7d')).not.toHaveText('-');
  await expect(found.locator('[data-price] svg').first()).toBeVisible();
});

test('another AZ shows its own estimates', async ({ page }) => {
  await watch(page, ['m7g.large']);
  await page.goto('/forecast');
  const found = card(page, 'm7g.large');
  const select = azSelect(found);
  await expect(select).toBeVisible();
  const names = await select.locator('option').evaluateAll((options) => options.map((o) => (o as HTMLOptionElement).value));
  expect(names.length).toBeGreaterThan(1);
  const seen = new Set<string>();
  for (const name of names) {
    await select.selectOption(name);
    await expect(select).toHaveValue(name);
    seen.add((await mid(found, 'price', '24h').textContent()) ?? '');
  }
  // the AZs of a type do not all have one price
  expect(seen.size).toBeGreaterThan(1);
});

test('an explanation that was run shows its summary, and is still there after a reload', async ({ page }) => {
  await watch(page, ['m7g.large']);
  await page.goto('/forecast');
  const section = card(page, 'm7g.large').locator('[data-explanation]');
  await expect(section.locator('[data-summary]')).toHaveCount(0);
  await section.getByRole('button', { name: msg('ko', 'forecast.explain.run') }).click();
  await expect(section.locator('[data-summary]')).toBeVisible();
  await expect(section.locator('[data-explain-state]')).toHaveText(msg('ko', 'forecast.explain.done'));
  await expect(section.locator('[data-advice]')).not.toHaveText('');

  await page.reload();
  await expect(card(page, 'm7g.large').locator('[data-explanation] [data-summary]')).toBeVisible();
  await expect(card(page, 'm7g.large').locator('[data-explanation]').getByRole('button', { name: msg('ko', 'forecast.explain.run') })).toHaveCount(0);
});

test('another Region changes the address and the card', async ({ page }) => {
  await watch(page, ['m7g.large']);
  await page.goto('/forecast');
  await expect(azSelect(card(page, 'm7g.large'))).toHaveValue(new RegExp(`^${HOME_REGION}`));

  await option(page, 'forecast-region', OTHER_REGION).click();
  await expect(page).toHaveURL(new RegExp(`[?&]region=${OTHER_REGION}(&|$)`));
  await expect(azSelect(card(page, 'm7g.large'))).toHaveValue(new RegExp(`^${OTHER_REGION}`));
});

test('a score with 15 days of history has its week as a heatmap, one with 2 days is marked as a reference', async ({ page }) => {
  await page.goto('/forecast?type=g6e.4xlarge');
  const long = card(page, 'g6e.4xlarge');
  await expect(long.locator('[data-profile] svg').first()).toBeVisible();
  await expect(long.locator('[data-score] [data-reference]')).toHaveCount(0);
  // the pair is on the daily list: its explanation is there without a request
  await expect(long.locator('[data-explanation] [data-summary]')).toBeVisible();

  await page.goto('/forecast?type=g5.12xlarge');
  const short = card(page, 'g5.12xlarge');
  await expect(short.locator('[data-score] [data-reference]')).toHaveText(msg('ko', 'forecast.reference.under14'));
  await expect(short.locator('[data-profile]')).toHaveCount(0);

  // three hours of history are too few for a forecast
  await page.goto('/forecast?type=g7e.2xlarge');
  await expect(card(page, 'g7e.2xlarge').locator('[data-score-missing]')).toHaveText(msg('ko', 'forecast.score.missing.short'));
});

test('at 360px the forecast of a type does not scroll sideways', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 800 });
  await watch(page, ['m7g.large', 'g5.12xlarge']);
  await page.goto('/forecast?type=g6e.4xlarge');
  await expect(card(page, 'g6e.4xlarge').locator('[data-profile] svg').first()).toBeVisible();
  await expect(card(page, 'm7g.large').locator('[data-price] svg').first()).toBeVisible();
  await expect(page.locator('[data-card]')).toHaveCount(3);
  expect(await scrollsSideways(page)).toBe(false);
});
