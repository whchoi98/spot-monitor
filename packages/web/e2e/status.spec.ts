import { expect, test, type Locator, type Page } from '@playwright/test';
import { FIRST_REGION, GENERAL_TYPES, GPU_TYPES, expectTypes, msg, option, radio, rows, rowTypes, storePref, watchProblems } from './helpers.js';

const spotColumn = `${FIRST_REGION}.spot`;

/** The lowest Spot price each row shows for the first region, top to bottom. */
async function prices(page: Page): Promise<number[]> {
  return page.locator(`tr[data-type] td[data-col="${spotColumn}"]`).evaluateAll((cells) =>
    cells.map((cell) => Number((cell.textContent ?? '').replace(/^[^0-9]*/, ''))),
  );
}

test('lists the fixture types; GPU leaves only GPU types, in the address and after a reload', async ({ page }) => {
  await page.goto('/');
  await expectTypes(page, GENERAL_TYPES);

  await option(page, 'mode', 'gpu').click();
  await expect(page).toHaveURL(/[?&]mode=gpu(&|$)/);
  await expectTypes(page, GPU_TYPES);

  await page.reload();
  await expectTypes(page, GPU_TYPES);
  await expect(radio(page, 'mode', 'gpu')).toBeChecked();
});

test('the price header of the first region sorts up, then down; back restores the order before', async ({ page }) => {
  await page.goto('/');
  await expectTypes(page, GENERAL_TYPES);
  const header = page.locator(`th[data-head="${spotColumn}"]`);
  const sort = page.locator(`button[data-sort="${spotColumn}"]`);

  await sort.click();
  await expect(header).toHaveAttribute('aria-sort', 'ascending');
  const up = await prices(page);
  expect(up).toHaveLength(GENERAL_TYPES.length);
  expect(up).toEqual([...up].sort((a, b) => a - b));
  expect(await rowTypes(page)).not.toEqual(GENERAL_TYPES);

  await sort.click();
  await expect(header).toHaveAttribute('aria-sort', 'descending');
  await expect.poll(() => prices(page)).toEqual([...up].reverse());

  await page.goBack();
  await expect(header).toHaveAttribute('aria-sort', 'ascending');
  await expect.poll(() => prices(page)).toEqual(up);

  await page.goBack();
  await expect(header).not.toHaveAttribute('aria-sort');
  await expectTypes(page, GENERAL_TYPES);
});

/** '+1.23%' and '−0.45%' as numbers; a missing change ('-') as null. */
async function changes(page: Page, column: string): Promise<(number | null)[]> {
  return page.locator(`tr[data-type] td[data-col="${column}"]`).evaluateAll((cells) =>
    cells.map((cell) => {
      const text = (cell.textContent ?? '').trim().replace('\u2212', '-').replace('%', '');
      return text === '-' || text === '' ? null : Number(text);
    }),
  );
}

/**
 * The first type of the panel of the largest changes. The panel starts on the rises; a region
 * where no price rose over the period has its entries under the falls.
 */
async function firstMover(page: Page): Promise<Locator> {
  const panel = page.locator('[data-panel="movers"]');
  await expect(panel).toBeVisible();
  const items = panel.locator('li[data-type]');
  if ((await items.count()) === 0) await option(page, 'movers', 'down').click();
  await expect(items.first()).toBeVisible();
  return items.first();
}

test('a region tab changes the address, the table and the panels above it; the index strip marks that region', async ({ page }) => {
  await page.goto('/');
  await expectTypes(page, GENERAL_TYPES);
  await expect(radio(page, 'region', FIRST_REGION)).toBeChecked();
  await expect(page.locator(`th[data-head="${FIRST_REGION}"]`)).toBeVisible();
  await expect(page.locator(`nav[data-strip] a[data-region="${FIRST_REGION}"]`)).toHaveAttribute('aria-current', 'true');

  await option(page, 'region', 'icn').click();
  await expect(page).toHaveURL(/[?&]region=icn(&|$)/);
  await expectTypes(page, GENERAL_TYPES);
  await expect(page.locator('th[data-head="icn"]')).toBeVisible();
  await expect(page.locator(`th[data-head="${FIRST_REGION}"]`)).toHaveCount(0);
  await expect(page.locator('nav[data-strip] a[data-region="icn"]')).toHaveAttribute('aria-current', 'true');
  await expect(page.locator(`nav[data-strip] a[data-region="${FIRST_REGION}"]`)).not.toHaveAttribute('aria-current');

  // the panel of the largest changes reads the prices of the same region as the table
  const mover = await firstMover(page);
  const type = await mover.getAttribute('data-type');
  const price = ((await mover.locator('a > span').nth(1).textContent()) ?? '').trim();
  expect(price).not.toBe('');
  // the cell names the AZ of that price before the price
  await expect(page.locator(`tr[data-type="${type}"] td[data-col="icn.spot"]`)).toHaveText(new RegExp(`${price.replace('.', '\\.')}$`));
  await expect(page.locator(`tr[data-type="${type}"] td[data-col="icn.spot"]`)).toContainText('ap-northeast-2');

  // every region side by side: the comparison of the regions takes the place of the three panels
  await option(page, 'region', 'all').click();
  await expect(page).toHaveURL(/[?&]region=all(&|$)/);
  await expect(page.locator('[data-panel="regions"] tr[data-region]')).toHaveCount(4);
  await expect(page.locator('[data-panel="movers"]')).toHaveCount(0);
  await expect(page.locator('th[data-head="icn"]')).toBeVisible();
  await expect(page.locator(`th[data-head="${FIRST_REGION}"]`)).toBeVisible();

  await page.goBack();
  await expect(radio(page, 'region', 'icn')).toBeChecked();
  await expect(page.locator('[data-panel="movers"]')).toBeVisible();
});

test('the change header sorts by the change, and the period switch changes what the change is measured over', async ({ page }) => {
  const column = `${FIRST_REGION}.change`;
  await page.goto('/');
  await expectTypes(page, GENERAL_TYPES);
  const header = page.locator(`th[data-head="${column}"]`);
  await expect(header).toContainText(msg('ko', 'col.change1d'));
  const day = await changes(page, column);
  expect(day.filter((value) => value != null).length).toBeGreaterThan(1);

  await page.locator(`button[data-sort="${column}"]`).click();
  await expect(page).toHaveURL(new RegExp(`[?&]sort=${FIRST_REGION}\\.change(&|$)`));
  await expect(header).toHaveAttribute('aria-sort', /ascending|descending/);
  const first = await header.getAttribute('aria-sort');
  const sorted = (await changes(page, column)).filter((value): value is number => value != null);
  expect(sorted).toEqual([...sorted].sort((a, b) => (first === 'ascending' ? a - b : b - a)));

  await option(page, 'chg', '7d').click();
  await expect(page).toHaveURL(/[?&]chg=7d(&|$)/);
  await expect(header).toContainText(msg('ko', 'col.change7d'));
  // the sort stays on the change column and now orders the 7-day changes
  await expect(header).toHaveAttribute('aria-sort', first ?? '');
  const week = (await changes(page, column)).filter((value): value is number => value != null);
  expect(week).toEqual([...week].sort((a, b) => (first === 'ascending' ? a - b : b - a)));
  expect(week).not.toEqual(sorted);

  await page.reload();
  await expect(radio(page, 'chg', '7d')).toBeChecked();
  await expect(header).toContainText(msg('ko', 'col.change7d'));
});

test('a type among the largest changes opens its screen, and "back to status" returns with the filters kept', async ({ page }) => {
  await page.goto('/?chg=7d');
  await expectTypes(page, GENERAL_TYPES);
  const mover = await firstMover(page);
  const type = (await mover.getAttribute('data-type')) ?? '';
  expect(GENERAL_TYPES).toContain(type);

  await mover.locator('a').click();
  await expect(page).toHaveURL(new RegExp(`[?&]open=${type.replace('.', '\\.')}(&|$)`));
  await expect(page.locator('[data-view="type"] h2')).toHaveText(type);
  await expect(page.locator('[data-view="type"] tr[data-az]').first()).toBeVisible();

  await page.locator('a[data-back]').click();
  await expect(page).not.toHaveURL(/open=/);
  await expect(page).toHaveURL(/[?&]chg=7d(&|$)/);
  await expectTypes(page, GENERAL_TYPES);
});

test('a cell of the index strip goes to the status of that region from any screen; the region tabs of a type screen keep the type', async ({ page }) => {
  await page.goto('/');
  await expectTypes(page, GENERAL_TYPES);
  await page.locator('nav[data-strip] a[data-region="nrt"]').click();
  await expect(page).toHaveURL(/[?&]region=nrt(&|$)/);
  await expect(radio(page, 'region', 'nrt')).toBeChecked();
  await expect(page.locator('th[data-head="nrt"]')).toBeVisible();

  // on a type screen the region tabs change the region and keep the type
  await page.goto('/?open=g6e.4xlarge&mode=gpu');
  const view = page.locator('[data-view="type"]');
  await expect(view.locator('tr[data-az^="us-east-1"]').first()).toBeVisible();
  await view.locator('label:has(input[name="region"][value="pdx"])').click();
  await expect(page).toHaveURL(/[?&]region=pdx(&|$)/);
  await expect(view.locator('h2')).toHaveText('g6e.4xlarge');
  await expect(view.locator('tr[data-az^="us-west-2"]').first()).toBeVisible();
  await expect(view.locator('tr[data-az^="us-east-1"]')).toHaveCount(0);

  // the strip is the way to the list of a region: it leaves the type and keeps the kind of instance
  await page.locator('nav[data-strip] a[data-region="icn"]').click();
  await expect(page).toHaveURL(/[?&]region=icn(&|$)/);
  await expect(page).not.toHaveURL(/open=/);
  await expect(view).toHaveCount(0);
  await expectTypes(page, GPU_TYPES);

  // and from the collection screen
  await page.goto('/collect');
  await expect(page.locator('tr[data-job][data-region]').first()).toBeVisible();
  await page.locator('nav[data-strip] a[data-region="pdx"]').click();
  await expect(page).toHaveURL(/\/\?region=pdx$/);
  await expectTypes(page, GENERAL_TYPES);
});

test('four regions side by side fit a 1,280px window (1,440px in GPU mode), and no region header runs into its own notice', async ({ page }) => {
  for (const lang of ['ko', 'en'] as const) {
    // a later choice of the language wins over the earlier one
    await storePref(page, 'sm.lang', lang);
    for (const [width, path] of [
      [1280, '/?region=all'],
      [1440, '/?region=all&mode=gpu'],
    ] as const) {
      await page.setViewportSize({ width, height: 800 });
      await page.goto(path);
      await expect(rows(page).first()).toBeVisible();
      const where = `${lang} ${width}`;
      const measured = await page.locator('tr[data-type]').first().evaluate((row) => {
        const table = row.closest('table')!;
        const box = table.parentElement!;
        const heads = [...table.querySelectorAll<HTMLElement>('thead th[scope="colgroup"]')].map((head) => {
          const cell = head.getBoundingClientRect();
          const short = head.querySelector('[data-part="code"]')!.getBoundingClientRect();
          const notice = head.querySelector('[data-part="age"]')!.getBoundingClientRect();
          return { head: head.dataset['head'], gap: notice.left - short.right, inside: notice.right <= cell.right + 0.5 && notice.top >= cell.top - 0.5 && notice.bottom <= cell.bottom + 0.5 };
        });
        return { over: table.scrollWidth - box.clientWidth, heads };
      });
      expect(measured.over, where).toBeLessThanOrEqual(0);
      expect(measured.heads, where).toHaveLength(4);
      for (const head of measured.heads) {
        expect(head.gap, `${where} ${head.head}: the notice starts after the region code`).toBeGreaterThanOrEqual(0);
        expect(head.inside, `${where} ${head.head}: the notice stays inside the header`).toBe(true);
      }
    }
  }
});

test('opening g6e.4xlarge shows its screen with the quote, the AZ table and a price chart; Esc closes it and the row has the focus again', async ({ page }) => {
  await page.goto('/?mode=gpu');
  const row = page.locator('tr[data-type="g6e.4xlarge"]');
  await row.click();
  await expect(page).toHaveURL(/[?&]open=g6e\.4xlarge(&|$)/);

  const view = page.locator('[data-view="type"]');
  await expect(view.getByRole('heading', { level: 2, name: 'g6e.4xlarge' })).toBeFocused();
  await expect(page).toHaveTitle(/^g6e\.4xlarge /);
  await expect(view.locator('[data-quote] [data-price]')).toHaveText(/^\d+\.\d+$/);
  await expect(view.locator('tr[data-az]').first()).toBeVisible();
  expect(await view.locator('tr[data-az]').count()).toBeGreaterThan(1);
  // the price line of at least one AZ is drawn
  await expect(view.locator('[data-chart="price"] svg path').first()).toBeVisible();
  // the screen of the type takes the place of the status
  await expect(page.locator('tr[data-type]')).toHaveCount(0);

  await page.keyboard.press('Escape');
  await expect(view).toHaveCount(0);
  await expect(page).not.toHaveURL(/open=/);
  await expect(row).toBeFocused();
});

test('the type screen draws the price history as daily candles and as lines again, and sets Spot beside On-Demand by region', async ({ page }) => {
  const problems = await watchProblems(page);
  await page.goto('/?open=g6e.4xlarge');
  const view = page.locator('[data-view="type"]');
  await expect(view.locator('[data-chart="price"] svg path').first()).toBeVisible();

  await view.locator('label:has(input[value="candle"])').click();
  await expect(view.locator('[data-chart="candle"] svg').first()).toBeVisible();
  await expect(view.locator('[data-chart="price"]')).toHaveCount(0);
  await view.locator('label:has(input[value="line"])').click();
  await expect(view.locator('[data-chart="price"] svg path').first()).toBeVisible();
  await expect(view.locator('[data-chart="candle"]')).toHaveCount(0);

  const gaps = view.locator('[data-panel="type-gaps"]');
  await expect(gaps.getByRole('heading', { name: msg('ko', 'chart.gap.title') })).toBeVisible();
  await expect(gaps.locator('[data-chart="gap"] svg').first()).toBeVisible();
  // the chart keeps a table for screen readers: a row for every region that has both prices
  await expect(gaps.locator('[data-chart="gap"] table tbody tr')).toHaveCount(4);
  expect(problems).toEqual([]);
});

for (const lang of ['ko', 'en'] as const) {
  test(`no dot of the regional price chart lies on a name or a figure, ${lang}`, async ({ page }) => {
    await storePref(page, 'sm.lang', lang);
    await page.goto('/?open=g6e.4xlarge');
    const chart = page.locator('[data-chart="gap"] svg').first();
    await expect(chart).toBeVisible();
    // the chart places its legend by the widths of a text face: in another face a dot lands on the name before it
    const covered = await chart.evaluate((svg) => {
      const dots = [...svg.querySelectorAll('circle')].map((dot) => dot.getBoundingClientRect());
      return [...svg.querySelectorAll('text')].flatMap((text) => {
        const box = text.getBoundingClientRect();
        const hit = dots.some((dot) => Math.min(box.right, dot.right) - Math.max(box.left, dot.left) > 0.5 && Math.min(box.bottom, dot.bottom) - Math.max(box.top, dot.top) > 0.5);
        return hit && text.textContent ? [text.textContent] : [];
      });
    });
    expect(covered).toEqual([]);
    // and a gap is left between the first name of the legend and the dot of the second
    const gap = await chart.evaluate((svg) => {
      const legend = [...svg.querySelectorAll(':scope > g[aria-hidden="true"] > text')].map((text) => text.getBoundingClientRect());
      const dots = [...svg.querySelectorAll(':scope > g[aria-hidden="true"] > circle')].map((dot) => dot.getBoundingClientRect());
      return legend[0] && dots[1] ? dots[1].left - legend[0].right : null;
    });
    expect(gap).not.toBeNull();
    expect(gap ?? 0).toBeGreaterThanOrEqual(2);
  });
}

test('the GPU view of all regions charts the best placement score of every GPU model by region; other views have no such chart', async ({ page }) => {
  const problems = await watchProblems(page);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/?region=all&mode=gpu');
  const scores = page.locator('[data-panel="scores"]');
  await expect(scores.getByRole('heading', { name: msg('ko', 'chart.scores.title') })).toBeVisible();
  await expect(scores.locator('[data-chart="scores"] svg').first()).toBeVisible();
  // a row of the chart's table for every cell that has a score
  expect(await scores.locator('[data-chart="scores"] table tbody tr').count()).toBeGreaterThan(1);

  await page.goto('/?region=all');
  await expect(rows(page).first()).toBeVisible();
  await expect(page.locator('[data-panel="scores"]')).toHaveCount(0);
  await page.goto('/?mode=gpu');
  await expect(rows(page).first()).toBeVisible();
  await expect(page.locator('[data-panel="scores"]')).toHaveCount(0);
  expect(problems).toEqual([]);
});

test('Ctrl+K, a part of a name and Enter open that type', async ({ page }) => {
  await page.goto('/');
  await expect(rows(page).first()).toBeVisible();

  await page.keyboard.press('Control+k');
  const search = page.getByRole('combobox', { name: msg('ko', 'search.label') });
  await expect(search).toBeFocused();
  await search.pressSequentially('p5.48');
  await expect(page.getByRole('option').first()).toContainText('p5.48xlarge');
  await page.keyboard.press('Enter');

  await expect(page).toHaveURL(/[?&]open=p5\.48xlarge(&|$)/);
  await expect(page.locator('[data-view="type"]').getByRole('heading', { level: 2, name: 'p5.48xlarge' })).toBeFocused();
});
