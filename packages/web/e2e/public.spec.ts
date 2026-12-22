import { expect, test } from '@playwright/test';
import { GENERAL_TYPES, expectTypes, msg } from './helpers.js';

const visitors = 'footer[data-statusbar] details[data-visitors]';

test('the site opens without a sign-in: no session is asked for and nothing leads to one', async ({ page }) => {
  const asked: string[] = [];
  page.on('request', (request) => asked.push(new URL(request.url()).pathname));
  await page.goto('/');
  await expectTypes(page, GENERAL_TYPES);
  await expect(page.locator('a[href^="/auth/"]')).toHaveCount(0);
  expect(asked.filter((path) => path === '/api/me' || path.startsWith('/auth/'))).toEqual([]);

  // an old bookmark of the sign-in lands on the status screen
  await page.goto('/auth/login');
  expect(new URL(page.url()).pathname).toBe('/');
  await expectTypes(page, GENERAL_TYPES);
});

test('every screen counts its visitor and says what the numbers are', async ({ page }) => {
  for (const path of ['/', '/find', '/collect', '/architecture']) {
    await page.goto(path);
    const count = page.locator(visitors);
    await expect(count).toHaveAttribute('data-visitors', 'ok');
    // this browser is one of them
    expect(Number((await count.locator('[data-active]').textContent())?.replace(/\D/g, ''))).toBeGreaterThanOrEqual(1);
    expect(Number((await count.locator('[data-total]').textContent())?.replace(/\D/g, ''))).toBeGreaterThanOrEqual(1);
  }

  const count = page.locator(visitors);
  await count.locator('summary').click();
  await expect(count.locator('[data-visitors-note]')).toBeVisible();
  await expect(count.locator('[data-visitors-note]')).toContainText(msg('ko', 'visitors.basis.total'));
  await expect(count.locator('dd[data-since]')).toHaveText(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}/);
  await page.keyboard.press('Escape');
  await expect(count.locator('[data-visitors-note]')).toBeHidden();
  await expect(count.locator('summary')).toBeFocused();
});

test('the visitor count is never answered from the stored data: offline it says that it cannot be read', async ({ page, context }) => {
  await page.goto('/');
  await expectTypes(page, GENERAL_TYPES);
  await page.evaluate(async () => {
    await navigator.serviceWorker.ready;
  });
  await page.reload();
  await expect(page.locator(visitors)).toHaveAttribute('data-visitors', 'ok');
  await expect.poll(() => page.evaluate(() => navigator.serviceWorker.controller !== null)).toBe(true);

  await context.setOffline(true);
  await page.reload();
  await expect(page.locator(visitors)).toHaveAttribute('data-visitors', 'failed');
  await expect(page.locator(visitors)).toContainText(msg('ko', 'visitors.failed'));
});
