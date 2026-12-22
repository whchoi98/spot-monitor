import { expect, test, type Page } from '@playwright/test';
import type { InstanceCatalog, RegionSnapshot } from '@spot-monitor/shared';
import { rows } from './helpers.js';

/** How many types stand in for each fixture type: the live site lists more than 1,300 in a region, the fixtures ten. */
const COPIES = 150;
const CATALOG = '**/api/catalog/instances';
const SNAPSHOT = '**/api/snapshot/*';

const copyOf = (type: string, n: number): string => (n === 0 ? type : type.replace('.', `x${n}.`));
const numbers = Array.from({ length: COPIES }, (_, n) => n);

const NO_WAIT = { catalog: 0, region: () => 0 };
const wait = (ms: number): Promise<void> => new Promise((done) => setTimeout(done, ms));

/**
 * Answers the catalog and the snapshots with every fixture type COPIES times, under names of their
 * own, each after the time `after` gives it. Every type has a score, as most have on the live site:
 * without any, the filters say so in words.
 */
async function manyTypes(page: Page, after: { catalog: number; region(): number } = NO_WAIT): Promise<void> {
  await page.route(CATALOG, async (route) => {
    const response = await route.fetch();
    const catalog = (await response.json()) as InstanceCatalog;
    await wait(after.catalog);
    const specs = Object.values(catalog.specs).flatMap((spec) => numbers.map((n) => ({ ...spec, type: copyOf(spec.type, n), family: copyOf(`${spec.family}.`, n).slice(0, -1) })));
    await route.fulfill({ response, json: { ...catalog, specs: Object.fromEntries(specs.map((spec) => [spec.type, spec])) } });
  });
  await page.route(SNAPSHOT, async (route) => {
    const ms = after.region();
    const response = await route.fetch();
    const snapshot = (await response.json()) as RegionSnapshot;
    await wait(ms);
    const scoreConfigs = Object.fromEntries(Object.entries(snapshot.scoreConfigs).map(([id, config]) => [id, { ...config, state: 'active' as const, reason: null }]));
    await route.fulfill({ response, json: { ...snapshot, scoreConfigs, types: snapshot.types.flatMap((entry) => numbers.map((n) => ({ ...entry, type: copyOf(entry.type, n), score: entry.score ?? 5 }))) } });
  });
}

for (const path of ['/', '/?region=all', '/?mode=gpu', '/?region=all&mode=gpu']) {
  test(`a long list keeps only the rows near the screen in the document, and its header in sight: ${path}`, async ({ page }) => {
    await manyTypes(page);
    await page.goto(path);
    await expect(rows(page).first()).toBeVisible();
    const table = page.locator('table:has(tr[data-type])');
    // the list is long: its rows are taller than any window
    expect(await table.evaluate((el) => el.getBoundingClientRect().height)).toBeGreaterThan(10_000);
    expect(await rows(page).count()).toBeLessThan(80);

    // the cells of the header stay, not their row
    const header = table.locator('thead th').first();
    const top = (await header.boundingBox())?.y ?? Number.NaN;
    await rows(page).first().hover();
    await page.mouse.wheel(0, 5_000);
    // other rows are on screen now, and the header stands where it stood or higher, still inside the window
    await expect(page.locator('tr[data-type="c6g.large"], tr[data-type="g5.12xlarge"]')).toHaveCount(0);
    const after = (await header.boundingBox())?.y ?? Number.NaN;
    expect(after).toBeGreaterThan(0);
    expect(after).toBeLessThanOrEqual(top);
  });
}

test('a short window still gives the table 360px and scrolls the screen to the notes under it', async ({ page }) => {
  await manyTypes(page);
  await page.setViewportSize({ width: 1280, height: 600 });
  await page.goto('/');
  await expect(rows(page).first()).toBeVisible();
  const box = page.locator('div:has(> table tr[data-type])');
  expect((await box.boundingBox())?.height).toBeGreaterThanOrEqual(355);
  expect(await rows(page).count()).toBeLessThan(80);
  const notes = page.locator('[data-notes]');
  await notes.scrollIntoViewIfNeeded();
  await expect(notes).toBeInViewport();
});

test('a list of a few types is only as tall as its rows', async ({ page }) => {
  await page.goto('/');
  await expect(rows(page)).toHaveCount(6);
  const box = page.locator('div:has(> table tr[data-type])');
  const outer = (await box.boundingBox())?.height ?? 0;
  const inner = (await box.locator('> table').boundingBox())?.height ?? 0;
  expect(Math.abs(outer - inner)).toBeLessThanOrEqual(4);
});

interface Shift {
  value: number;
  hadRecentInput: boolean;
  sources: Array<{ node: Node | null; previousRect: DOMRect; currentRect: DOMRect }>;
}

for (const [width, height] of [
  [390, 844],
  [1024, 768],
  [1440, 900],
] as const) {
  for (const path of ['/', '/?mode=gpu', '/find', '/gpu', '/collect', '/architecture']) {
    test(`nothing jumps when the data arrives: ${path} at ${width}px`, async ({ page }) => {
      await page.setViewportSize({ width, height });
      await page.addInitScript(() => {
        const store = window as unknown as { shifts: Array<{ value: number; moved: string[] }> };
        store.shifts = [];
        new PerformanceObserver((list) => {
          for (const entry of list.getEntries() as unknown as Shift[]) {
            if (entry.hadRecentInput) continue;
            const moved = entry.sources.map(({ node, previousRect: a, currentRect: b }) => {
              const at = node instanceof Element ? node : node?.parentElement;
              return `${at?.tagName.toLowerCase()}.${at?.getAttribute('class')} y${Math.round(a.y)} h${Math.round(a.height)} to y${Math.round(b.y)} h${Math.round(b.height)}`;
            });
            store.shifts.push({ value: entry.value, moved });
          }
        }).observe({ type: 'layout-shift', buffered: true });
      });
      // the order of a slow line: the page, the catalog, then the regions one after another
      let turn = 0;
      await manyTypes(page, { catalog: 150, region: () => 300 + 80 * ++turn });
      await page.goto(path, { waitUntil: 'networkidle' });
      await expect(page.locator('nav[data-strip] [data-index="gpu"]')).toHaveCount(4);
      // two frames: the shift of the last answer is reported after it is painted
      await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
      const shifts = await page.evaluate(() => (window as unknown as { shifts: Array<{ value: number; moved: string[] }> }).shifts);
      expect(shifts.reduce((sum, shift) => sum + shift.value, 0), JSON.stringify(shifts, null, 1)).toBeLessThan(0.1);
    });
  }
}
