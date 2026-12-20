import { expect, test, type Page } from '@playwright/test';
import { GENERAL_TYPES, GPU_TYPES, msg, watchProblems } from './helpers.js';

const candidates = (page: Page) => page.locator('tr[data-candidate]');
const keys = (page: Page): Promise<string[]> => candidates(page).evaluateAll((rows) => rows.map((row) => row.getAttribute('data-candidate') ?? ''));
const count = (page: Page) => page.locator('[data-view="find"] [data-count]');
const pick = (page: Page, key: string) => page.locator(`tr[data-candidate="${key}"] input[name="sel"]`);
const picked = (page: Page) => page.locator('[data-panel="picked"]');
const code = (page: Page) => picked(page).locator('pre code');
/** The option of a row of checkboxes or of a segmented control: the input is visually hidden, so the label takes the click. */
const choice = (page: Page, name: string, value: string) => page.locator(`[data-view="find"] label:has(input[name="${name}"][value="${value}"])`);

test('the navigation leads to the finder: one candidate for each type and region, cheapest first', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('navigation').getByRole('link', { name: msg('ko', 'nav.find') }).click();
  await expect(page).toHaveURL(/\/find$/);
  await expect(page).toHaveTitle(new RegExp(`^${msg('ko', 'nav.find')} - `));

  // six general types in four regions
  await expect(candidates(page)).toHaveCount(GENERAL_TYPES.length * 4);
  await expect(count(page)).toHaveText(msg('ko', 'find.count', { n: String(GENERAL_TYPES.length * 4) }));
  const prices = await candidates(page).locator('td[data-col="price"]').evaluateAll((cells) => cells.map((cell) => Number(cell.textContent)));
  expect(prices.every((price) => Number.isFinite(price) && price > 0)).toBe(true);
  expect(prices).toEqual([...prices].sort((a, b) => a - b));

  // the reading of "can I keep it" sits beside the reading of "can I get it"
  const first = candidates(page).first();
  await expect(first.locator('td[data-col="score"]')).not.toBeEmpty();
  await expect(first.locator('td[data-col="survival"]')).toHaveText(/\d+(\.\d+)?%/);
});

test('a condition narrows the list, is kept in the address and is there again after a reload', async ({ page }) => {
  await page.goto('/find');
  await expect(candidates(page)).toHaveCount(24);

  await choice(page, 'regions', 'icn').click();
  await expect(page).toHaveURL(/[?&]regions=icn(&|$)/);
  await expect(candidates(page)).toHaveCount(GENERAL_TYPES.length);
  expect((await keys(page)).every((key) => key.endsWith('@icn'))).toBe(true);

  await page.reload();
  await expect(candidates(page)).toHaveCount(GENERAL_TYPES.length);
  await expect(page.locator('input[name="regions"][value="icn"]')).toBeChecked();

  // typed conditions come from the address as well
  await page.goto('/find?regions=icn&vcpu=4-');
  await expect.poll(() => keys(page)).toEqual(['m7g.xlarge@icn', 'm7g.2xlarge@icn']);

  // "every region" takes the region condition away again
  await choice(page, 'regions', '').click();
  await expect(page).not.toHaveURL(/regions=/);
  await expect(candidates(page)).toHaveCount(8);
});

test('selected candidates give their types in the formats of the places that ask for Spot capacity', async ({ page, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await page.goto('/find');
  await expect(candidates(page)).toHaveCount(24);
  await expect(picked(page)).toContainText(msg('ko', 'find.picked.empty'));

  await pick(page, 'm7g.large@icn').check();
  await pick(page, 'm7g.xlarge@icn').check();
  await pick(page, 'c6g.large@nrt').check();
  await expect(page).toHaveURL(/[?&]sel=m7g\.large(@|%40)icn/);
  await expect(picked(page).locator('li[data-picked]')).toHaveCount(3);
  // one line per type, in the order of family and size, whatever the order of the clicks
  await expect(code(page)).toHaveText('c6g.large,m7g.large,m7g.xlarge');

  await page.locator('[data-panel="picked"] [data-copy="types"]').click();
  await expect(page.locator('[data-panel="picked"] [data-copy="types"]')).toHaveText(msg('ko', 'code.copied'));
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe('c6g.large,m7g.large,m7g.xlarge');

  await choice(page, 'copy', 'karpenter').click();
  await expect(code(page)).toContainText('node.kubernetes.io/instance-type');
  await expect(code(page)).toContainText('values: ["c6g.large", "m7g.large", "m7g.xlarge"]');

  await choice(page, 'copy', 'score').click();
  await expect(code(page)).toContainText('aws ec2 get-spot-placement-scores');
  await expect(code(page)).toContainText('--region-names ap-northeast-1 ap-northeast-2');

  // the selection is part of the address: a reload and a shared link show the same candidates
  await page.reload();
  await expect(picked(page).locator('li[data-picked]')).toHaveCount(3);
  await expect(pick(page, 'm7g.xlarge@icn')).toBeChecked();

  await picked(page).getByRole('button', { name: msg('ko', 'find.picked.clear'), exact: true }).click();
  await expect(page).not.toHaveURL(/sel=/);
  await expect(picked(page)).toContainText(msg('ko', 'find.picked.empty'));
});

test('GPU mode lists the GPU types with their GPU, and the charts draw without a refused load', async ({ page }) => {
  const problems = await watchProblems(page);
  await page.goto('/find');
  await expect(candidates(page)).toHaveCount(24);
  await choice(page, 'mode', 'gpu').click();
  await expect(page).toHaveURL(/[?&]mode=gpu(&|$)/);
  await expect(candidates(page)).toHaveCount(GPU_TYPES.length * 4);
  await expect(page.locator('[data-view="find"] table[data-mode="gpu"] th[data-col="gpu"]')).toBeVisible();
  const types = new Set((await keys(page)).map((key) => key.split('@')[0]));
  expect([...types].sort()).toEqual([...GPU_TYPES].sort());

  await expect(page.locator('[data-chart="bands"] svg').first()).toBeVisible();
  await expect(page.locator('[data-chart="trend"] svg path').first()).toBeVisible();
  expect(problems).toEqual([]);
});
