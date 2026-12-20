import { expect, test, type Page } from '@playwright/test';
import { GENERAL_TYPES, expectTypes, rows } from './helpers.js';

const offlineNotice = '[data-notice="offline"]';

/** Loads the app until its service worker controls the page and has stored the data of one visit. */
async function visitUntilStored(page: Page): Promise<void> {
  await page.goto('/');
  await expectTypes(page, GENERAL_TYPES);
  await page.evaluate(async () => {
    await navigator.serviceWorker.ready;
  });
  await page.reload();
  await expectTypes(page, GENERAL_TYPES);
  await expect.poll(() => page.evaluate(() => navigator.serviceWorker.controller !== null)).toBe(true);
  await expect
    .poll(() =>
      page.evaluate(async () => {
        const cache = await caches.open('sm-data');
        return (await cache.keys()).filter((request) => new URL(request.url).pathname.startsWith('/api/snapshot/')).length;
      }),
    )
    .toBe(4);
}

test('offline after a first visit: the table still shows and the notice gives the collection time', async ({ page, context }) => {
  await visitUntilStored(page);
  await expect(page.locator(offlineNotice)).toHaveCount(0);

  await context.setOffline(true);
  await page.reload();

  await expectTypes(page, GENERAL_TYPES);
  // the newest snapshot was collected a minute before the server started: a clock time of today, or a date just after midnight
  await expect(page.locator(offlineNotice)).toHaveText(/^오프라인, 마지막 수집 시각 (\d{1,2}:\d{2}|\d{4}-\d{2}-\d{2} \d{1,2}:\d{2})$/);

  await context.setOffline(false);
  await expect(page.locator(offlineNotice)).toHaveCount(0);
});

test('a 401 from a snapshot sends the page to the sign-in once', async ({ browser }) => {
  // without the service worker, so the page's own requests can be answered here
  const context = await browser.newContext({ serviceWorkers: 'block' });
  const page = await context.newPage();
  let signIns = 0;
  await page.route('**/auth/login', async (route) => {
    signIns++;
    await route.fulfill({ status: 200, contentType: 'text/html', body: '<!doctype html><title>sign-in</title><p id="sign-in">sign-in</p>' });
  });
  await page.route('**/api/snapshot/**', (route) => route.fulfill({ status: 401, contentType: 'application/json', body: '{"error":"unauthorized"}' }));

  await page.goto('/');
  await expect(page.locator('#sign-in')).toBeVisible();
  expect(new URL(page.url()).pathname).toBe('/auth/login');
  // four snapshots answered 401 together; one visit to the sign-in
  expect(signIns).toBe(1);
  await context.close();
});

test('a session that ends while the stored data still answers sends the page to the sign-in once', async ({ page }) => {
  await visitUntilStored(page);
  await expect(rows(page).first()).toBeVisible();

  let signIns = 0;
  await page.route('**/auth/login', async (route) => {
    signIns++;
    await route.fulfill({ status: 200, contentType: 'text/html', body: '<!doctype html><title>sign-in</title><p id="sign-in">sign-in</p>' });
  });
  // the session check is a path the service worker has no rule for, so it reaches the network
  await page.route('**/api/me', (route) => route.fulfill({ status: 401, contentType: 'application/json', body: '{"error":"unauthorized"}' }));

  await page.reload();
  await expect(page.locator('#sign-in')).toBeVisible();
  expect(new URL(page.url()).pathname).toBe('/auth/login');
  expect(signIns).toBe(1);
});
