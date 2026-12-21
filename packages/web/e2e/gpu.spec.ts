import { expect, test, type Page } from '@playwright/test';
import { GPU_TYPES, msg, option, radio, rows, scrollsSideways, watchProblems } from './helpers.js';

/** The models of scripts/make-dev-data.mjs, as the address names them. */
const QWEN = 'Qwen/Qwen2.5-7B-Instruct';
const GEMMA = 'google/gemma-2-9b-it';
/** A GGUF version with many long requests at once: only the largest GPU type holds it within 90%. */
const HEAVY = '/gpu?q=gguf-q4_k_m&conc=64&ctx=32768';

const need = (page: Page) => page.locator('[data-need] strong');
const row = (page: Page, type: string) => page.locator(`tr[data-type="${type}"]`);
const count = (page: Page) => page.locator('[data-view="gpu"] [data-count]');
const model = (page: Page) => page.locator('select[name="model"]');

test('the navigation leads to the GPU screen: the first model, its need and a verdict for every GPU type', async ({ page }) => {
  const problems = await watchProblems(page);
  await page.goto('/');
  await page.getByRole('navigation').getByRole('link', { name: msg('ko', 'nav.gpu') }).click();
  await expect(page).toHaveURL(/\/gpu$/);
  await expect(page).toHaveTitle(new RegExp(`^${msg('ko', 'nav.gpu')} - `));

  await expect(model(page)).toHaveValue(QWEN);
  await expect(need(page)).toHaveText('16.04 GiB');
  await expect(rows(page)).toHaveCount(GPU_TYPES.length);
  await expect(page.locator('tr[data-type][data-fit="ok"]')).toHaveCount(GPU_TYPES.length);
  await expect(count(page)).toHaveText(msg('ko', 'gpu.count', { n: '4', ok: '4' }));
  // the verdict is a word, not a color alone
  await expect(row(page, 'g6e.4xlarge').locator('td[data-col="fit"]')).toContainText(msg('ko', 'gpu.fit.ok'));
  await expect(page.locator('[data-chart="fit"] svg').first()).toBeVisible();
  // a version that is not GGUF has no CPU line
  await expect(page.locator('[data-cpu]')).toHaveCount(0);
  expect(problems).toEqual([]);
});

test('another model or quantization changes the need and the rows, and the address keeps the choice', async ({ page }) => {
  await page.goto('/gpu');
  await expect(need(page)).toHaveText('16.04 GiB');
  await expect(row(page, 'g5.12xlarge').locator('td[data-col="gpus"]')).toHaveText(msg('ko', 'gpu.gpus.one'));

  await model(page).selectOption(GEMMA);
  await expect(page).toHaveURL(/[?&]model=google(%2F|\/)gemma-2-9b-it(&|$)/);
  await expect(need(page)).toHaveText('22.38 GiB');
  // 22.38 GiB is more than 90% of one 24 GiB GPU
  await expect(row(page, 'g5.12xlarge').locator('td[data-col="gpus"]')).toHaveText(msg('ko', 'gpu.gpus.many', { n: '2' }));
  await expect(page.locator('[data-model-note="gated"]')).toBeVisible();
  await expect(page.locator('[data-model-note="noArch"]')).toBeVisible();

  await page.reload();
  await expect(model(page)).toHaveValue(GEMMA);
  await expect(need(page)).toHaveText('22.38 GiB');

  await model(page).selectOption(QWEN);
  await option(page, 'q', 'gguf-q4_k_m').click();
  await expect(page).toHaveURL(/[?&]q=gguf-q4_k_m(&|$)/);
  await expect(need(page)).toHaveText('5.24 GiB');
  await expect(page.locator('[data-cpu]')).toBeVisible();
});

test('a bar of the chart of needs chooses its quantization', async ({ page }) => {
  const problems = await watchProblems(page);
  await page.goto('/gpu');
  await expect(need(page)).toHaveText('16.04 GiB');
  const panel = page.locator('[data-panel="needs"]');
  await expect(panel.getByRole('heading', { name: msg('ko', 'chart.needs.title') })).toBeVisible();
  const bars = panel.locator('[data-chart="needs"] svg g.ztd-mark');
  // a bar for every version of the model, in the order of the quantization control
  await expect(bars).toHaveCount(5);

  await bars.nth(1).click();
  await expect(page).toHaveURL(/[?&]q=gguf-q4_k_m(&|$)/);
  await expect(radio(page, 'q', 'gguf-q4_k_m')).toBeChecked();
  await expect(need(page)).not.toHaveText('16.04 GiB');
  // the first bar is the version the address means without q
  await bars.nth(0).click();
  await expect(page).not.toHaveURL(/[?&]q=/);
  await expect(need(page)).toHaveText('16.04 GiB');

  // a model with one version has no such chart
  await model(page).selectOption(GEMMA);
  await expect(need(page)).not.toHaveText('16.04 GiB');
  await expect(page.locator('[data-panel="needs"]')).toHaveCount(0);
  expect(problems).toEqual([]);
});

test('the comparison view shows every quantization of the model side by side', async ({ page }) => {
  await page.goto('/gpu');
  await expect(page.locator('table[data-fit-table]')).toBeVisible();

  await option(page, 'view', 'matrix').click();
  await expect(page).toHaveURL(/[?&]view=matrix(&|$)/);
  await expect(page.locator('table[data-matrix]')).toBeVisible();
  // the original and four GGUF quantizations
  await expect(page.locator('th[data-variant]')).toHaveCount(5);
  await expect(rows(page)).toHaveCount(GPU_TYPES.length);
  await expect(page.locator('table[data-matrix] td[data-fit]')).toHaveCount(GPU_TYPES.length * 5);
  await expect(row(page, 'p5.48xlarge').locator('td[data-fit]').first()).toContainText(msg('ko', 'gpu.fit.ok'));
  // the rows of the comparison have one order
  await expect(page.locator('select[name="sort"]')).toHaveCount(0);

  await option(page, 'view', 'table').click();
  await expect(page).not.toHaveURL(/view=/);
  await expect(page.locator('table[data-fit-table]')).toBeVisible();
});

test('a size typed by hand is estimated without a model', async ({ page }) => {
  await page.goto('/gpu');
  await expect(need(page)).toHaveText('16.04 GiB');

  await model(page).selectOption('custom');
  await expect(page).toHaveURL(/[?&]model=custom(&|$)/);
  await expect(page.locator('[data-need-hint]')).toHaveText(msg('ko', 'gpu.need.enter'));
  await expect(page.locator('table[data-fit-table]')).toHaveCount(0);

  // 70 billion parameters of 16 bits: a 130.39 GiB file, 10% beside it and 20% for the KV cache
  await page.locator('input[name="params"]').fill('70');
  await page.locator('input[name="bits"]').fill('16');
  await expect(page).toHaveURL(/[?&]params=70(&|$)/);
  await expect(page).toHaveURL(/[?&]bits=16(&|$)/);
  await expect(need(page)).toHaveText('169.50 GiB');
  await expect(page.locator('[data-model-note="custom"]')).toBeVisible();
  await expect(row(page, 'p5.48xlarge')).toHaveAttribute('data-fit', 'ok');
  await expect(row(page, 'g6e.4xlarge')).toHaveAttribute('data-fit', 'no');
  await expect(count(page)).toHaveText(msg('ko', 'gpu.count', { n: '4', ok: '1' }));

  await page.reload();
  await expect(model(page)).toHaveValue('custom');
  await expect(page.locator('input[name="params"]')).toHaveValue('70');
  await expect(need(page)).toHaveText('169.50 GiB');
});

test('the formula of the estimate is copied as text', async ({ page, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await page.goto('/gpu');
  await expect(need(page)).toHaveText('16.04 GiB');

  await page.locator('[data-formula] summary').click();
  const copy = page.locator('[data-copy="formula"]');
  await copy.click();
  await expect(copy).toHaveText(msg('ko', 'code.copied'));
  const lines = (await page.evaluate(() => navigator.clipboard.readText())).split('\n');
  expect(lines).toHaveLength(4);
  expect(lines[2]).toBe('kv_cache  = 2 x 28 layers x 4 kv_heads x 128 head_dim x 8192 tokens x 2 bytes x 1 requests = 0.44 GiB');
  expect(lines[3]).toBe('required  = file + overhead + kv_cache = 16.04 GiB');
});

test('the CPU line of a GGUF version opens the finder with the memory it needs', async ({ page }) => {
  await page.goto(HEAVY);
  await expect(need(page)).toHaveText('116.80 GiB');
  await expect(row(page, 'p5.48xlarge')).toHaveAttribute('data-fit', 'ok');
  await expect(page.locator('tr[data-type][data-fit="tight"]')).toHaveCount(3);
  await expect(page.locator('[data-cpu]')).toContainText(msg('ko', 'gpu.cpu', { mem: '117', n: '0' }));

  await page.locator('[data-cpu] a[data-to-find]').click();
  await expect(page).toHaveURL(/\/find\?mem=117-&regions=iad$/);
  await expect(page).toHaveTitle(new RegExp(`^${msg('ko', 'nav.find')} - `));
  // the finder holds the condition and, as the line said, has no general type that large
  await expect(page.locator('[data-view="find"] [data-count]')).toHaveText(msg('ko', 'find.count', { n: '0' }));
  await expect(page.locator('tr[data-candidate]')).toHaveCount(0);
});

test('at 360x800 neither view scrolls the page sideways, with the formula open', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 800 });
  await page.goto(HEAVY);
  await expect(rows(page)).toHaveCount(GPU_TYPES.length);
  await page.locator('[data-formula] summary').click();
  await expect(page.locator('[data-copy="formula"]')).toBeVisible();
  expect(await scrollsSideways(page), 'table view').toBe(false);

  await option(page, 'view', 'matrix').click();
  await expect(page.locator('table[data-matrix] td[data-fit]').first()).toBeVisible();
  expect(await scrollsSideways(page), 'comparison view').toBe(false);
});
