import { expect, type Locator, type Page } from '@playwright/test';
import { REGIONS, translate, type Lang, type MessageKey, type MessageParams } from '@spot-monitor/shared';

/** The types of scripts/make-dev-data.mjs in the order the table starts with (family, then size). */
export const GENERAL_TYPES = ['c6g.large', 'm7g.medium', 'm7g.large', 'm7g.xlarge', 'm7g.2xlarge', 't4g.nano'];
export const GPU_TYPES = ['g5.12xlarge', 'g6e.4xlarge', 'g7e.2xlarge', 'p5.48xlarge'];

/** The first region of the app, as the column names of the table spell it. */
export const FIRST_REGION = REGIONS[0]?.short ?? '';

export const msg = (lang: Lang, key: MessageKey, params?: MessageParams): string => translate(lang, key, params);

export const rows = (page: Page): Locator => page.locator('tr[data-type]');

export async function rowTypes(page: Page): Promise<string[]> {
  return rows(page).evaluateAll((list) => list.map((row) => row.getAttribute('data-type') ?? ''));
}

/** Waits until the table shows exactly these types in this order. */
export async function expectTypes(page: Page, types: string[]): Promise<void> {
  await expect.poll(() => rowTypes(page)).toEqual(types);
}

/** The option of a segmented control; its radio button is visually hidden, so the label takes the click. */
export const option = (page: Page, name: string, value: string): Locator => page.locator(`label:has(input[name="${name}"][value="${value}"])`);

export const radio = (page: Page, name: string, value: string): Locator => page.locator(`input[name="${name}"][value="${value}"]`);

/** Console errors (a refused Content Security Policy load is one), uncaught errors and policy violations of a page. */
export async function watchProblems(page: Page): Promise<string[]> {
  const problems: string[] = [];
  page.on('console', (message) => {
    if (message.type() === 'error') problems.push(`console: ${message.text()}`);
  });
  page.on('pageerror', (error) => problems.push(`pageerror: ${error.message}`));
  await page.exposeFunction('reportPolicyViolation', (text: string) => {
    problems.push(`csp: ${text}`);
  });
  await page.addInitScript(() => {
    document.addEventListener('securitypolicyviolation', (event) => {
      const report = (window as unknown as { reportPolicyViolation(text: string): void }).reportPolicyViolation;
      report(`${event.violatedDirective} ${event.blockedURI}`);
    });
  });
  return problems;
}

/** Sets a preference before the app starts, the way a returning visitor has it. */
export async function storePref(page: Page, key: 'sm.lang' | 'sm.theme', value: string): Promise<void> {
  await page.addInitScript(([k, v]) => localStorage.setItem(k as string, v as string), [key, value]);
}

/** True when the page itself scrolls sideways. */
export async function scrollsSideways(page: Page): Promise<boolean> {
  return page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth);
}
