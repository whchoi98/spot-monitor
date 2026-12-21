import { expect, test, type Page } from '@playwright/test';
import { scrollsSideways, watchProblems } from './helpers.js';

// The chat panel against the built app. The server answers with its scripted model
// (CHAT_FAKE_MODEL in playwright.config.ts): a question about a price looks up the cheapest types.

const QUESTION = '서울 최저 가격';
const panelOf = (page: Page) => page.locator('[data-chat-panel]');
const inputOf = (page: Page) => page.locator('textarea[name="chat"]');
const messagesOf = (page: Page) => panelOf(page).locator('[data-chat-msg]');
const opener = (page: Page) => page.locator('[data-chat-open]');

/** Opens a screen and the panel, once the server knows this browser: a question needs the visitor cookie. */
async function openChat(page: Page, path = '/collect'): Promise<void> {
  await page.goto(path);
  await expect(page.locator('footer[data-statusbar] details[data-visitors="ok"]')).toHaveCount(1);
  await opener(page).click();
  await expect(panelOf(page)).toBeVisible();
}

/** Sends a question and waits until its answer is whole. */
async function ask(page: Page, text = QUESTION): Promise<void> {
  await inputOf(page).fill(text);
  await inputOf(page).press('Enter');
  await expect(panelOf(page).locator('[data-chat-msg="assistant"]').last()).toHaveAttribute('data-state', 'done');
}

test('a question gets an answer as an event stream, with a link that opens the finder with its rows selected', async ({ page }) => {
  const problems = await watchProblems(page);
  const streams: string[] = [];
  page.on('response', (response) => {
    if (new URL(response.url()).pathname === '/api/chat') streams.push(`${response.status()} ${response.headers()['content-type'] ?? ''}`);
  });

  await openChat(page);
  await expect(opener(page)).toHaveAttribute('aria-expanded', 'true');
  await expect(panelOf(page)).toHaveAttribute('role', 'complementary');
  await expect(panelOf(page).locator('[data-chat-example]')).toHaveCount(4);
  await expect(inputOf(page)).toBeFocused();

  // the panel is a column of 380px at the right edge and the screen ends where it begins
  const main = await page.locator('main').boundingBox();
  const column = await panelOf(page).boundingBox();
  expect(column?.width).toBe(380);
  expect((column?.x ?? 0) + (column?.width ?? 0)).toBe(1440);
  expect((main?.x ?? 0) + (main?.width ?? 0)).toBeLessThanOrEqual((column?.x ?? 0) + 0.5);
  expect(await scrollsSideways(page)).toBe(false);

  await ask(page);
  await expect(panelOf(page).locator('[data-chat-msg="user"]')).toContainText(QUESTION);
  const answer = panelOf(page).locator('[data-chat-msg="assistant"]');
  // the scripted model names the cheapest type the tool found; the words it wrote before the tool are gone
  await expect(answer).toContainText(/[a-z0-9-]+\.[a-z0-9]+/);
  await expect(answer).not.toContainText('가격을 확인하겠습니다');
  await expect(answer.locator('[data-chat-at]')).toHaveText(/^데이터 수집 시각 /);
  const link = answer.locator('a[data-chat-ref]').first();
  await expect(link).toHaveText('표에서 보기');
  expect(streams).toEqual(['200 text/event-stream; charset=utf-8']);

  await link.click();
  await expect(page).toHaveURL(/\/find\?.*sel=/);
  await expect(page.locator('[data-panel="picked"] li[data-picked]').first()).toBeVisible();
  // next to the screen the panel stays, with the conversation
  await expect(messagesOf(page)).toHaveCount(2);
  expect(await scrollsSideways(page)).toBe(false);
  expect(problems).toEqual([]);
});

test('the conversation stays over a change of screen and a reload, and a new chat empties it', async ({ page }) => {
  await openChat(page);
  await ask(page);
  await expect(messagesOf(page)).toHaveCount(2);
  const answer = await panelOf(page).locator('[data-chat-msg="assistant"]').innerText();

  await page.getByRole('link', { name: '현황', exact: true }).click();
  await expect(page.locator('tr[data-type]').first()).toBeVisible();
  await expect(messagesOf(page)).toHaveCount(2);

  await page.reload();
  await expect(panelOf(page)).toBeVisible();
  await expect(messagesOf(page)).toHaveCount(2);
  expect(await panelOf(page).locator('[data-chat-msg="assistant"]').innerText()).toBe(answer);

  // a second question goes with the first and its answer
  await ask(page, '그 타입의 다른 리전 가격');
  await expect(messagesOf(page)).toHaveCount(4);

  await panelOf(page).locator('[data-chat-new]').click();
  await expect(messagesOf(page)).toHaveCount(0);
  await expect(panelOf(page).locator('[data-chat-example]')).toHaveCount(4);
  await page.reload();
  await expect(panelOf(page)).toBeVisible();
  await expect(messagesOf(page)).toHaveCount(0);
});

test('an example question is sent as it reads', async ({ page }) => {
  await openChat(page);
  const example = panelOf(page).locator('[data-chat-example]').first();
  const text = await example.innerText();
  await example.click();
  await expect(panelOf(page).locator('[data-chat-msg="user"]')).toContainText(text);
  await expect(panelOf(page).locator('[data-chat-msg="assistant"]')).toHaveAttribute('data-state', 'done');
  await expect(panelOf(page).locator('a[data-chat-ref]').first()).toBeVisible();
});

test('at 360px the panel covers the whole screen, does not scroll sideways and closes with Escape', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 800 });
  await openChat(page, '/');
  await expect(panelOf(page)).toHaveAttribute('role', 'dialog');
  await expect(panelOf(page)).toHaveAttribute('aria-modal', 'true');
  expect(await panelOf(page).boundingBox()).toEqual({ x: 0, y: 0, width: 360, height: 800 });
  // the screen under it is out of reach
  await expect(page.locator('main')).toBeHidden();
  expect(await scrollsSideways(page)).toBe(false);

  await ask(page);
  expect(await scrollsSideways(page)).toBe(false);
  const overflow = await panelOf(page).evaluate((panel) => panel.scrollWidth > panel.clientWidth);
  expect(overflow).toBe(false);

  await page.keyboard.press('Escape');
  await expect(panelOf(page)).toHaveCount(0);
  await expect(opener(page)).toBeFocused();
  await expect(page.locator('main')).toBeVisible();

  // a link under an answer opens its screen and closes the panel over it
  await opener(page).click();
  await panelOf(page).locator('a[data-chat-ref]').first().click();
  await expect(page).toHaveURL(/\/find\?/);
  await expect(panelOf(page)).toHaveCount(0);
  await expect(page.locator('main')).toBeVisible();
});

test('offline the input is off and says why', async ({ page, context }) => {
  await openChat(page);
  await expect(inputOf(page)).toBeEnabled();
  await context.setOffline(true);
  await expect(inputOf(page)).toBeDisabled();
  await expect(panelOf(page).locator('[data-chat-reason]')).toHaveText('오프라인이어서 질문을 보낼 수 없습니다');
  await context.setOffline(false);
  await expect(inputOf(page)).toBeEnabled();
  await expect(panelOf(page).locator('[data-chat-reason]')).toHaveCount(0);
});

test('the collection status says how much the chat was used today', async ({ page }) => {
  await page.goto('/collect');
  await expect(page.locator('[data-chat-usage]')).toHaveText(/^오늘 챗봇 질문 \d+건 \(한도 2,000건\), 모델 호출 \d+회$/);
});

// What the server refuses and what fails on the way is answered here, without the service worker
// in between, so that the page's own requests can be answered by the test.
test('a refusal keeps the question in the input, an error in the stream takes the answer away, and a chat that is off turns the input off', async ({ browser }) => {
  const context = await browser.newContext({ serviceWorkers: 'block' });
  const page = await context.newPage();
  await openChat(page);

  await page.route('**/api/chat', (route) =>
    route.fulfill({ status: 429, contentType: 'application/json', headers: { 'retry-after': '120' }, body: '{"error":"rate-limited"}' }),
  );
  await inputOf(page).fill(QUESTION);
  await inputOf(page).press('Enter');
  const error = panelOf(page).locator('[data-chat-error]');
  await expect(error).toHaveText(/^질문이 너무 잦습니다\. .*\d{1,2}:\d{2} 이후에 다시 보낼 수 있습니다$/);
  await expect(inputOf(page)).toHaveValue(QUESTION);
  await expect(messagesOf(page)).toHaveCount(0);

  await page.unroute('**/api/chat');
  await page.route('**/api/chat', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'text/event-stream; charset=utf-8',
      body: 'event: status\ndata: {"phase":"start"}\n\nevent: delta\ndata: {"text":"쓰다 만 답"}\n\nevent: error\ndata: {"reason":"timeout"}\n\n',
    }),
  );
  await inputOf(page).press('Enter');
  await expect(error).toHaveText('답변이 제한 시간 안에 끝나지 않았습니다. 질문을 나누어 다시 보내 주세요');
  await expect(messagesOf(page)).toHaveCount(2);
  await expect(panelOf(page).locator('[data-chat-msg="assistant"]')).not.toContainText('쓰다 만 답');
  await expect(panelOf(page).locator('[data-chat-cut]')).toBeVisible();
  await expect(inputOf(page)).toHaveValue('');

  // the status says the chat is off: no question can be typed
  await page.route('**/api/status', async (route) => {
    const response = await route.fetch();
    const body = (await response.json()) as { chat?: Record<string, unknown> };
    await route.fulfill({ response, json: { ...body, chat: { ...body.chat, enabled: false } } });
  });
  await page.reload();
  await expect(panelOf(page)).toBeVisible();
  await expect(inputOf(page)).toBeDisabled();
  await expect(panelOf(page).locator('[data-chat-reason]')).toHaveText('챗봇이 꺼져 있습니다');
  await context.close();
});
