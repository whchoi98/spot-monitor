import { expect, test, type Page } from '@playwright/test';
import { GENERAL_TYPES, expectTypes, msg, radio } from './helpers.js';

const star = (page: Page, type: string) => page.locator(`tr[data-type="${type}"] td[data-col="star"] button`);
const watchOnly = (page: Page) => page.locator('button[data-watch]');

test('a starred type is still on the watchlist after a reload, and "watchlist only" leaves that type alone', async ({ page }) => {
  await page.goto('/');
  await expectTypes(page, GENERAL_TYPES);
  await expect(star(page, 'm7g.large')).toHaveAttribute('aria-pressed', 'false');

  await star(page, 'm7g.large').click();
  await expect(star(page, 'm7g.large')).toHaveAttribute('aria-pressed', 'true');
  await expect(star(page, 'm7g.xlarge')).toHaveAttribute('aria-pressed', 'false');

  await page.reload();
  await expectTypes(page, GENERAL_TYPES);
  await expect(star(page, 'm7g.large')).toHaveAttribute('aria-pressed', 'true');

  await watchOnly(page).click();
  await expect(page).toHaveURL(/[?&]watch=1(&|$)/);
  await expect(watchOnly(page)).toHaveAttribute('aria-pressed', 'true');
  await expectTypes(page, ['m7g.large']);

  // the address alone brings the same view back
  await page.reload();
  await expectTypes(page, ['m7g.large']);

  await watchOnly(page).click();
  await expect(page).not.toHaveURL(/watch=/);
  await expectTypes(page, GENERAL_TYPES);
});

test('"watchlist only" with nothing on the list says how to add a type, in place of an empty table', async ({ page }) => {
  await page.goto('/?watch=1');
  await expect(page.getByText(msg('ko', 'watch.empty'))).toBeVisible();
  await expect(page.locator('tr[data-type]')).toHaveCount(0);
});

test('the star of the type screen puts the type on the list of that screen and on the status table', async ({ page }) => {
  await page.goto('/?open=m7g.large');
  const list = page.locator('nav[data-rail]');
  // nothing is on the watchlist yet: the list starts on the family
  await expect(radio(page, 'rail', 'family')).toBeChecked();
  await expect(list.locator('li[data-type]')).toHaveCount(4);

  await page.locator('[data-quote] button[aria-pressed]').click();
  await expect(page.locator('[data-quote] button[aria-pressed]')).toHaveAttribute('aria-pressed', 'true');
  await page.locator('label:has(input[name="rail"][value="watch"])').click();
  await expect(list.locator('li[data-type]')).toHaveCount(1);
  await expect(list.locator('li[data-type="m7g.large"] a')).toHaveAttribute('aria-current', 'true');

  await page.locator('a[data-back]').click();
  await expectTypes(page, GENERAL_TYPES);
  await expect(star(page, 'm7g.large')).toHaveAttribute('aria-pressed', 'true');
});
