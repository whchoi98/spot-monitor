import { AxeBuilder } from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { scrollsSideways, storePref } from './helpers.js';

interface Screen {
  name: string;
  path: string;
  /** Resolves when the screen has its data on it. */
  ready(page: Page): Promise<void>;
}

const SCREENS: Screen[] = [
  {
    name: 'status',
    path: '/',
    ready: async (page) => {
      await expect(page.locator('tr[data-type]').first()).toBeVisible();
    },
  },
  {
    name: 'status with GPU types',
    path: '/?mode=gpu',
    ready: async (page) => {
      await expect(page.locator('tr[data-type="p5.48xlarge"]')).toBeVisible();
    },
  },
  {
    name: 'comparison of the regions',
    path: '/?region=all',
    ready: async (page) => {
      await expect(page.locator('tr[data-type]').first()).toBeVisible();
      // below 900px the screen shows one region at a time, so there is no comparison to wait for
      if ((page.viewportSize()?.width ?? 0) >= 900) await expect(page.locator('[data-panel="regions"] tr[data-region]')).toHaveCount(4);
    },
  },
  {
    name: 'comparison of the regions with GPU types',
    path: '/?region=all&mode=gpu',
    ready: async (page) => {
      await expect(page.locator('tr[data-type="p5.48xlarge"]').first()).toBeVisible();
      // below 900px the screen shows one region at a time: no comparison and no chart of scores
      if ((page.viewportSize()?.width ?? 0) >= 900) await expect(page.locator('[data-chart="scores"] svg').first()).toBeVisible();
    },
  },
  {
    name: 'type screen of g6e.4xlarge',
    path: '/?open=g6e.4xlarge',
    ready: async (page) => {
      await expect(page.locator('tr[data-az]').first()).toBeVisible();
      await expect(page.locator('[data-chart="price"] svg path').first()).toBeVisible();
    },
  },
  {
    name: 'type screen of g6e.4xlarge with daily candles',
    path: '/?open=g6e.4xlarge',
    ready: async (page) => {
      await expect(page.locator('[data-chart="price"] svg path').first()).toBeVisible();
      await page.locator('[data-view="type"] label:has(input[value="candle"])').click();
      await expect(page.locator('[data-chart="candle"] svg').first()).toBeVisible();
      await expect(page.locator('[data-chart="gap"] svg').first()).toBeVisible();
    },
  },
  {
    name: 'finder',
    path: '/find',
    ready: async (page) => {
      await expect(page.locator('tr[data-candidate]').first()).toBeVisible();
      await expect(page.locator('[data-chart="trend"] svg path').first()).toBeVisible();
    },
  },
  {
    name: 'finder with GPU types and a selection',
    path: '/find?mode=gpu&sel=g6e.4xlarge@icn,p5.48xlarge@iad',
    ready: async (page) => {
      await expect(page.locator('tr[data-candidate]').first()).toBeVisible();
      await expect(page.locator('[data-panel="picked"] pre code')).toBeVisible();
    },
  },
  {
    name: 'GPU and models',
    path: '/gpu',
    ready: async (page) => {
      await expect(page.locator('tr[data-type][data-fit]').first()).toBeVisible();
      await expect(page.locator('[data-chart="fit"] svg').first()).toBeVisible();
      await expect(page.locator('[data-chart="needs"] svg').first()).toBeVisible();
    },
  },
  {
    name: 'comparison of quantizations',
    path: '/gpu?view=matrix',
    ready: async (page) => {
      await expect(page.locator('table[data-matrix] td[data-fit]').first()).toBeVisible();
    },
  },
  {
    name: 'forecast without a watched type',
    path: '/forecast',
    ready: async (page) => {
      await expect(page.locator('[data-view="forecast"] [data-empty]')).toBeVisible();
    },
  },
  {
    name: 'forecast of a type',
    path: '/forecast?type=g6e.4xlarge',
    ready: async (page) => {
      const card = page.locator('[data-card="g6e.4xlarge"]');
      await expect(card.locator('[data-price] svg').first()).toBeVisible();
      await expect(card.locator('[data-profile] svg').first()).toBeVisible();
      await expect(card.locator('[data-explanation] [data-summary]')).toBeVisible();
    },
  },
  {
    name: 'collection status',
    path: '/collect',
    ready: async (page) => {
      await expect(page.locator('tr[data-job][data-region]').first()).toBeVisible();
      await expect(page.locator('tr[data-error]').first()).toBeVisible();
    },
  },
  {
    name: 'architecture',
    path: '/architecture',
    ready: async (page) => {
      await expect(page.locator('[data-panel="flow"] [data-node]')).toHaveCount(16);
      await expect(page.locator('[data-figure][data-real="yes"]')).toBeVisible();
      await expect(page.locator('[data-panel="accuracy"] [data-group]').first()).toBeVisible();
    },
  },
  {
    name: 'architecture with chosen steps',
    path: '/architecture?flow=forecast',
    ready: async (page) => {
      await expect(page.locator('[data-figure][data-real="yes"]')).toBeVisible();
      await page.locator('[data-step="predict"]').click();
      await page.locator('[data-step="range"]').click();
      await expect(page.locator('[data-figure][data-stage="range"]')).toBeVisible();
    },
  },
];

async function seriousViolations(page: Page): Promise<string[]> {
  const { violations } = await new AxeBuilder({ page }).analyze();
  return violations
    .filter((v) => v.impact === 'serious' || v.impact === 'critical')
    .flatMap((v) => v.nodes.map((node) => `${v.id}: ${node.target.join(' ')} — ${node.failureSummary?.split('\n')[1]?.trim() ?? ''}`));
}

for (const theme of ['light', 'dark'] as const) {
  for (const lang of ['ko', 'en'] as const) {
    for (const screen of SCREENS) {
      test(`axe: ${screen.name}, ${theme}, ${lang}`, async ({ page }) => {
        await storePref(page, 'sm.theme', theme);
        await storePref(page, 'sm.lang', lang);
        await page.goto(screen.path);
        await screen.ready(page);
        await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
        expect(await seriousViolations(page)).toEqual([]);
      });
    }
  }
}

for (const width of [360, 768, 1280, 1760]) {
  for (const lang of ['ko', 'en'] as const) {
    test(`no sideways scroll of the page at ${width}px, ${lang}`, async ({ page }) => {
      await storePref(page, 'sm.lang', lang);
      await page.setViewportSize({ width, height: 800 });
      for (const screen of SCREENS) {
        await page.goto(screen.path);
        await screen.ready(page);
        expect(await scrollsSideways(page), `${screen.name} at ${width}px`).toBe(false);
      }
    });
  }
}

test('at 360px the search field starts in line with the app name and shows its whole placeholder in both languages', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 800 });
  for (const lang of ['ko', 'en'] as const) {
    await page.goto('/');
    await page.evaluate((value) => localStorage.setItem('sm.lang', value), lang);
    await page.reload();
    await expect(page.locator('tr[data-type]').first()).toBeVisible();
    const clipped = await page.getByRole('combobox').evaluate((input: HTMLInputElement) => {
      const probe = document.createElement('span');
      const style = getComputedStyle(input);
      probe.style.font = style.font;
      probe.style.letterSpacing = style.letterSpacing;
      probe.style.position = 'absolute';
      probe.style.visibility = 'hidden';
      probe.style.whiteSpace = 'nowrap';
      probe.textContent = input.placeholder;
      document.body.append(probe);
      const textWidth = probe.getBoundingClientRect().width;
      probe.remove();
      const room = input.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
      return { placeholder: input.placeholder, textWidth: Math.ceil(textWidth), room: Math.floor(room) };
    });
    expect(clipped.textWidth, `${lang}: "${clipped.placeholder}" needs ${clipped.textWidth}px, has ${clipped.room}px`).toBeLessThanOrEqual(clipped.room);
    // the second row of the bar holds its controls without pushing the first one out to the left
    const brand = await page.locator('header a[href="/"]').first().boundingBox();
    const field = await page.locator('header div:has(> input[role="combobox"])').boundingBox();
    expect(field?.x ?? -1, `${lang}: search field at ${field?.x}px, app name at ${brand?.x}px`).toBeGreaterThanOrEqual((brand?.x ?? 0) - 0.5);
  }
});

/** Text whose line is not a whole multiple of 4px, as `tag "text" size/line`. Text inside a drawing has no line box. */
async function offGridLines(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const found = new Set<string>();
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const el = node.parentElement;
      const text = node.textContent?.trim() ?? '';
      // a keycap centers its text in a 20px box: an 18px line between two 1px borders
      if (!el || text === '' || el.closest('svg, script, style, kbd') || el.getClientRects().length === 0) continue;
      const style = getComputedStyle(el);
      const line = parseFloat(style.lineHeight);
      if (Number.isNaN(line) || line % 4 !== 0) found.add(`${el.tagName.toLowerCase()} "${text.slice(0, 20)}" ${style.fontSize}/${style.lineHeight}`);
    }
    return [...found];
  });
}

test('text lines are whole multiples of 4px, so rows and hairlines land on whole pixels', async ({ page }) => {
  for (const screen of SCREENS) {
    await page.goto(screen.path);
    await screen.ready(page);
    expect(await offGridLines(page), screen.name).toEqual([]);
  }
  // rows of one kind share one whole-pixel height
  await page.goto('/collect');
  await expect(page.locator('tr[data-job][data-region]').first()).toBeVisible();
  const heights = (selector: string) => page.locator(selector).evaluateAll((rows) => [...new Set(rows.map((row) => row.getBoundingClientRect().height))]);
  expect(await heights('tr[data-job][data-region]'), 'collection rows').toHaveLength(1);
  expect((await heights('tr[data-job][data-region]'))[0]! % 1, 'collection row height').toBe(0);
  await page.goto('/?open=g6e.4xlarge');
  await expect(page.locator('[data-view="type"] tr[data-az]').first()).toBeVisible();
  expect(await heights('[data-view="type"] tr[data-az]'), 'AZ rows').toHaveLength(1);
  expect((await heights('[data-view="type"] tr[data-az]'))[0]! % 1, 'AZ row height').toBe(0);
});

test('at 360px every table of the type screen fits its box in both languages', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 800 });
  for (const lang of ['ko', 'en'] as const) {
    await page.goto('/?open=g6e.4xlarge');
    await page.evaluate((value) => localStorage.setItem('sm.lang', value), lang);
    await page.reload();
    // a narrow screen shows the type in one column
    await expect(page.locator('[data-view="type"] tr[data-az]').first()).toBeVisible();
    const cut = await page.locator('[data-view="type"] table').evaluateAll((tables) =>
      tables
        .map((table) => ({ caption: table.querySelector('caption')?.textContent ?? '', needs: table.parentElement!.scrollWidth, has: table.parentElement!.clientWidth }))
        // the chart keeps its data table in a 1px box for screen readers
        .filter((box) => box.has > 1 && box.needs > box.has)
        .map((box) => `"${box.caption}" needs ${box.needs}px, has ${box.has}px`),
    );
    expect(cut, lang).toEqual([]);
  }
});

test('numbers are set in the fixed-width face and phrases in the text face', async ({ page }) => {
  const face = (selector: string) => page.locator(selector).first().evaluate((el) => getComputedStyle(el).fontFamily);
  await page.goto('/collect');
  await expect(page.locator('dd[data-stat="total"]')).toBeVisible();
  const text = await face('body');
  const mono = await face('dd[data-stat="total"]');
  expect(mono).not.toBe(text);
  // "30 minutes" is a phrase, not a figure to compare down a column
  expect(await face('dd[data-stat="interval"]')).toBe(text);
  // the time a model was read is a phrase in a line of figures
  await page.goto('/gpu');
  await expect(page.locator('[data-need] time')).toBeVisible();
  expect(await face('[data-need] dd')).toBe(mono);
  expect(await face('[data-need] time')).toBe(text);
  await page.goto('/?open=g6e.4xlarge');
  await expect(page.locator('[data-chart="price"] svg path').first()).toBeVisible();
  // axis figures such as 2.400 read like the figures of the table beside them
  expect(await face('[data-chart="price"] svg g > text[text-anchor="end"]')).toBe(await face('[data-view="type"] tr[data-az] td'));
});

// The chat panel, open: next to the screen with a question and its answer, and over a narrow screen with its examples.
for (const theme of ['light', 'dark'] as const) {
  for (const lang of ['ko', 'en'] as const) {
    test(`axe: chat panel next to the collection status with an answer, ${theme}, ${lang}`, async ({ page }) => {
      await storePref(page, 'sm.theme', theme);
      await storePref(page, 'sm.lang', lang);
      await page.goto('/collect');
      // a question needs the visitor cookie the first read of the page brings
      await expect(page.locator('footer[data-statusbar] details[data-visitors="ok"]')).toHaveCount(1);
      await page.locator('[data-chat-open]').click();
      const panel = page.locator('[data-chat-panel]');
      await panel.locator('textarea[name="chat"]').fill(lang === 'ko' ? '서울 최저 가격' : 'lowest price in Seoul');
      await panel.locator('textarea[name="chat"]').press('Enter');
      await expect(panel.locator('[data-chat-msg="assistant"]')).toHaveAttribute('data-state', 'done');
      await expect(panel.locator('a[data-chat-ref]').first()).toBeVisible();
      await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
      expect(await seriousViolations(page)).toEqual([]);
    });
  }
  test(`axe: chat panel over a narrow screen with its examples, ${theme}`, async ({ page }) => {
    await storePref(page, 'sm.theme', theme);
    await page.setViewportSize({ width: 360, height: 800 });
    await page.goto('/');
    await page.locator('[data-chat-open]').click();
    await expect(page.locator('[data-chat-panel][role="dialog"] [data-chat-example]')).toHaveCount(4);
    await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
    expect(await seriousViolations(page)).toEqual([]);
  });
}
