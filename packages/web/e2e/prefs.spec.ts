import { expect, test, type Page } from '@playwright/test';
import { GPU_TYPES, expectTypes, option, radio, watchProblems } from './helpers.js';

/**
 * Korean text left on an English page: text nodes and the attributes a reader meets (tooltip,
 * accessible name, placeholder). Text marked as another language, such as the name of a
 * language in its own words, is not counted.
 */
async function hangulLeft(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const hangul = /[\u3131-\u318E\uAC00-\uD7A3]/;
    const found: string[] = [];
    // the chart library wraps the app in an element that repeats the page language, so compare the values
    const marked = (el: Element | null): boolean => {
      const holder = el?.closest('[lang]');
      return holder != null && holder.getAttribute('lang') !== document.documentElement.lang;
    };
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const text = node.textContent ?? '';
      if (hangul.test(text) && !marked(node.parentElement)) found.push(text.trim());
    }
    for (const el of document.querySelectorAll('[title], [aria-label], [placeholder]')) {
      for (const name of ['title', 'aria-label', 'placeholder']) {
        const value = el.getAttribute(name);
        if (value && hangul.test(value) && !marked(el)) found.push(`${name}="${value}"`);
      }
    }
    return found;
  });
}

test('English leaves no Korean on the status screen, the type screen or the collection screen, and a reload keeps it', async ({ page }) => {
  await page.goto('/?mode=gpu');
  await expectTypes(page, GPU_TYPES);
  await expect(page.locator('html')).toHaveAttribute('lang', 'ko');

  await option(page, 'lang', 'en').click();
  await expect(page.locator('html')).toHaveAttribute('lang', 'en');
  await expectTypes(page, GPU_TYPES);
  expect(await hangulLeft(page)).toEqual([]);

  await page.reload();
  await expectTypes(page, GPU_TYPES);
  await expect(page.locator('html')).toHaveAttribute('lang', 'en');
  await expect(radio(page, 'lang', 'en')).toBeChecked();
  expect(await hangulLeft(page)).toEqual([]);

  await page.goto('/?mode=gpu&open=g6e.4xlarge');
  await expect(page.locator('[data-view="type"] tr[data-az]').first()).toBeVisible();
  await expect(page.locator('[data-chart="price"] svg path').first()).toBeVisible();
  await expect(page.locator('nav[data-rail] li[data-type]').first()).toBeVisible();
  expect(await hangulLeft(page)).toEqual([]);

  await page.goto('/collect');
  await expect(page.locator('tr[data-job][data-region]').first()).toBeVisible();
  await expect(page.locator('tr[data-error]').first()).toBeVisible();
  expect(await hangulLeft(page)).toEqual([]);
});

test('the app starts dark, light sets the theme of the page and a reload keeps it; neither theme logs an error or breaks the content policy', async ({ page }) => {
  const problems = await watchProblems(page);
  await page.goto('/?mode=gpu&open=g6e.4xlarge');
  await expect(page.locator('[data-view="type"] tr[data-az]').first()).toBeVisible();
  // nothing is stored yet: dark, also where the system asks for light (playwright.config.ts)
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  await expect(radio(page, 'theme', 'dark')).toBeChecked();
  await expect(page.locator('[data-chart="price"] svg path').first()).toBeVisible();
  const darkBackground = await page.evaluate(() => getComputedStyle(document.body).backgroundColor);

  await option(page, 'theme', 'light').click();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
  const lightBackground = await page.evaluate(() => getComputedStyle(document.body).backgroundColor);
  expect(lightBackground).not.toBe(darkBackground);

  await page.reload();
  await expect(page.locator('[data-view="type"] tr[data-az]').first()).toBeVisible();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
  await expect(radio(page, 'theme', 'light')).toBeChecked();
  expect(await page.evaluate(() => getComputedStyle(document.body).backgroundColor)).toBe(lightBackground);
  await expect(page.locator('[data-chart="price"] svg path').first()).toBeVisible();

  await page.goto('/collect');
  await expect(page.locator('tr[data-job][data-region]').first()).toBeVisible();
  await option(page, 'theme', 'dark').click();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  expect(await page.evaluate(() => getComputedStyle(document.body).backgroundColor)).toBe(darkBackground);

  expect(problems).toEqual([]);
});
