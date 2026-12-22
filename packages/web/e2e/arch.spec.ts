import { expect, test, type Locator, type Page } from '@playwright/test';
import { msg, option, storePref, watchProblems } from './helpers.js';

const flow = (page: Page): Locator => page.locator('[data-panel="flow"]');
const model = (page: Page): Locator => page.locator('[data-panel="model"]');
const step = (within: Locator, id: string): Locator => within.locator(`[data-step="${id}"]`);

async function open(page: Page, path = '/architecture'): Promise<void> {
  await page.goto(path);
  await expect(flow(page).locator('[data-node]')).toHaveCount(16);
  await expect(model(page).locator('[data-figure][data-real="yes"]')).toBeVisible();
  // a text in another font has another width
  await page.evaluate(() => document.fonts.ready);
}

for (const lang of ['ko', 'en'] as const) {
  test(`every text of the drawings stays in its box, ${lang}`, async ({ page }) => {
    await storePref(page, 'sm.lang', lang);
    await open(page);
    const out = await page.evaluate(() => {
      const found: string[] = [];
      const inside = (text: Element, box: DOMRect) => {
        const at = text.getBoundingClientRect();
        if (at.left < box.left || at.right > box.right - 2 || at.top < box.top || at.bottom > box.bottom) found.push(`${text.textContent} ${Math.round(at.right - box.right)}px`);
      };
      for (const box of document.querySelectorAll('[data-node], [data-zone]')) {
        for (const text of box.querySelectorAll('text')) inside(text, box.querySelector('rect')!.getBoundingClientRect());
      }
      const figure = document.querySelector('[data-figure]')!;
      for (const text of figure.querySelectorAll('text')) inside(text, figure.getBoundingClientRect());
      return found;
    });
    expect(out).toEqual([]);
  });
}

test('the four flows light their way, and the address keeps the chosen one', async ({ page }) => {
  await open(page);
  await expect(flow(page).locator('[data-node="chronos"][data-lit]')).toHaveCount(0);
  await option(page, 'arch-flow', 'forecast').click();
  await expect(page).toHaveURL(/\/architecture\?flow=forecast$/);
  await expect(flow(page).locator('[data-node="chronos"][data-lit]')).toHaveCount(1);
  await step(flow(page), 'explain').click();
  await expect(flow(page).locator('[data-node][data-lit]')).toHaveCount(3);
  await expect(flow(page).locator('[data-detail]')).toContainText('Claude Sonnet 5.5');

  // the browser's way back leads to the flow before, without its step
  await page.goBack();
  await expect(flow(page).locator('[data-node="browser"][data-lit]')).toHaveCount(1);
  await expect(flow(page).locator('[data-step][aria-pressed="true"]')).toHaveCount(0);
});

for (const width of [360, 1440, 1760]) {
  test(`nothing under the steps moves while they are gone through, ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    for (const lang of ['ko', 'en'] as const) {
      await page.goto('/');
      await page.evaluate((value) => localStorage.setItem('sm.lang', value), lang);
      for (const id of ['view', 'collect', 'forecast', 'chat']) {
        await open(page, `/architecture?flow=${id}`);
        const top = (): Promise<number> => model(page).evaluate((el) => el.getBoundingClientRect().top + window.scrollY);
        const before = await top();
        for (const button of await flow(page).locator('[data-step]').all()) {
          await button.click();
          expect(await top(), `${id}, ${lang}`).toBe(before);
        }
        // playing changes the name of its button, not its size
        await flow(page).locator('[data-play]').click();
        expect(await top(), `${id}, ${lang}, playing`).toBe(before);
      }
    }
  });
}

test('the steps play one after another by themselves', async ({ page }) => {
  await page.clock.install();
  await open(page);
  await flow(page).locator('[data-play]').click();
  await expect(step(flow(page), 'page')).toHaveAttribute('aria-pressed', 'true');
  // the text of the first step is longer than the shortest time of a step
  await page.clock.runFor(6_100);
  await expect(step(flow(page), 'page')).toHaveAttribute('aria-pressed', 'true');
  await page.clock.runFor(3_000);
  await expect(step(flow(page), 'request')).toHaveAttribute('aria-pressed', 'true');
  await expect(flow(page).locator('[data-play]')).toHaveText(msg('ko', 'arch.pause'));
});

test('on a phone a chosen step brings the component its data starts from into the window of the drawing', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await open(page, '/architecture?flow=forecast');
  for (const [id, node] of [['predict', 'chronos'], ['store', 'fjob'], ['prepare', 'hf']] as const) {
    await step(flow(page), id).click();
    await expect
      .poll(() =>
        flow(page).locator(`[data-node="${node}"] rect`).evaluate((rect) => {
          const box = rect.closest('[data-map]')!.getBoundingClientRect();
          const at = rect.getBoundingClientRect();
          return at.left >= box.left - 1 && at.right <= box.right + 1;
        }),
      )
      .toBe(true);
  }
});

for (const [how, less] of [
  ['the system asks for less motion', (page: Page) => page.emulateMedia({ reducedMotion: 'reduce' })],
  ['the motion of the screen is turned off', (page: Page) => page.getByRole('button', { name: msg('ko', 'arch.motion.off') }).click()],
] as const) {
  test(`on a phone the drawing jumps to a chosen step when ${how}`, async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await open(page, '/architecture?flow=forecast');
    await less(page);
    const box = flow(page).locator('[data-map]');
    // where the drawing stands in the frame after the click, and where it comes to rest
    const [first, last] = await step(flow(page), 'predict').evaluate(async (button, drawing) => {
      const frame = () => new Promise((done) => requestAnimationFrame(done));
      (button as HTMLButtonElement).click();
      await frame();
      await frame();
      const at = drawing!.scrollLeft;
      await new Promise((done) => setTimeout(done, 800));
      return [at, drawing!.scrollLeft];
    }, await box.elementHandle());
    expect(last).toBeGreaterThan(0);
    expect(first).toBe(last);
  });
}

test('on a phone the menu shows the screen it is on', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const inside = (): Promise<boolean> =>
    page.locator('nav [aria-current="page"]').evaluate((link) => {
      const [nav, at] = [link.closest('nav')!.getBoundingClientRect(), link.getBoundingClientRect()];
      return at.left >= nav.left - 1 && at.right <= nav.right + 1;
    });
  for (const lang of ['ko', 'en'] as const) {
    await page.goto('/');
    await page.evaluate((value) => localStorage.setItem('sm.lang', value), lang);
    for (const path of ['/architecture', '/collect', '/']) {
      await page.goto(path);
      await page.evaluate(() => document.fonts.ready);
      await expect.poll(inside, `${path}, ${lang}`).toBe(true);
      expect(await page.evaluate(() => window.scrollY)).toBe(0);
    }
  }
});

const running = (page: Page): Promise<number> => page.evaluate(() => document.getAnimations().filter((a) => a.playState === 'running' && 'animationName' in a && String(a.animationName).includes('dots')).length);

test('the dots run, and one button stops all of them', async ({ page }) => {
  await open(page);
  expect(await running(page)).toBeGreaterThan(5);
  await page.getByRole('button', { name: msg('ko', 'arch.motion.off') }).click();
  expect(await running(page)).toBe(0);
  await expect(flow(page).locator('[data-dots]').first()).toBeHidden();
});

test('nothing runs for a visitor who asked the system for less motion', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await open(page);
  expect(await running(page)).toBe(0);
  await expect(flow(page).locator('[data-dots]').first()).toBeHidden();
});

test('the screen reads what is stored and nothing else: no error, no refused load, no request that writes or asks a model', async ({ page }) => {
  const problems = await watchProblems(page);
  const asked: string[] = [];
  page.on('request', (request) => asked.push(`${request.method()} ${new URL(request.url()).pathname}`));
  await open(page);
  for (const id of ['collect', 'forecast', 'chat']) await option(page, 'arch-flow', id).click();
  for (const button of await page.locator('[data-step]').all()) await button.click();
  expect(problems).toEqual([]);
  expect(asked.filter((line) => line.includes('/api/forecast') || line.includes('/api/series') || line.includes('/api/status')).length).toBeGreaterThanOrEqual(3);
  expect(asked.filter((line) => /explain|\/api\/chat/.test(line) || (/^(POST|PUT|DELETE)/.test(line) && !line.includes('/api/presence')))).toEqual([]);
});

test('without the forecast and the status the drawings and the texts are still there', async ({ page }) => {
  await page.route(/\/api\/(status|forecast|series)/, (route) => route.fulfill({ status: 503, json: { error: 'unavailable' } }));
  await page.goto('/architecture');
  await expect(flow(page).locator('[data-node]')).toHaveCount(16);
  await expect(model(page).locator('[data-figure][data-real="no"]')).toBeVisible();
  await expect(model(page)).toContainText(msg('ko', 'arch.model.sample'));
  await expect(page.locator('[data-panel="accuracy"]')).toContainText(msg('ko', 'error.loadFailed'));
  await expect(page.locator('[data-panel="accuracy"]')).not.toContainText(msg('ko', 'arch.accuracy.none'));
  await expect(page.locator('[data-panel="choices"] [data-choice]')).toHaveCount(6);
});
