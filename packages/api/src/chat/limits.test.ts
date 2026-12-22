import { MemoryTableStore, PK_CHAT_USAGE, chatUsageSk } from '@spot-monitor/store';
import { describe, expect, it, vi } from 'vitest';
import { CHAT_DEFAULTS, type Config } from '../config.js';
import { createChatLimits, type ChatLimits } from './limits.js';

const DAY19 = 1797638400; // 2026-12-19T00:00:00Z
const NOON = DAY19 + 12 * 3600;
const ADDRESS = '198.51.100.7';

function setup(over: Partial<Config['chat']> = {}, table = new MemoryTableStore()) {
  const clock = { now: NOON };
  const limits = createChatLimits({ table, chat: { ...CHAT_DEFAULTS, ...over }, now: () => clock.now });
  return { limits, table, clock };
}
/** One question from start to end; the reason when it is refused. */
async function ask(limits: ChatLimits, visitor: string, address = ADDRESS, calls = 1): Promise<'ok' | string> {
  const admitted = await limits.admit(visitor, address);
  if (!admitted.ok) return admitted.reason;
  await admitted.done(calls);
  return 'ok';
}

describe('createChatLimits', () => {
  it('admits 30 questions of a visitor in ten minutes and refuses the 31st until the window ends', async () => {
    const { limits, clock } = setup();
    for (let i = 1; i <= 30; i++) expect(await ask(limits, 'v1'), `question ${i}`).toBe('ok');
    const refused = await limits.admit('v1', ADDRESS);
    expect(refused).toMatchObject({ ok: false, reason: 'rate-limited' });
    if (refused.ok) throw new Error('admitted');
    expect(refused.retryAfterSec).toBeGreaterThanOrEqual(1);
    expect(refused.retryAfterSec).toBeLessThanOrEqual(600);
    // another visitor is not refused for it
    expect(await ask(limits, 'v2', '203.0.113.9')).toBe('ok');
    clock.now += refused.retryAfterSec;
    expect(await ask(limits, 'v1')).toBe('ok');
  });
  it('refuses the 91st question of one address, whoever asks it', async () => {
    const { limits } = setup();
    for (let i = 1; i <= 90; i++) expect(await ask(limits, `v${i}`), `question ${i}`).toBe('ok');
    const refused = await limits.admit('v91', ADDRESS);
    expect(refused).toMatchObject({ ok: false, reason: 'rate-limited' });
    if (!refused.ok) expect(refused.retryAfterSec).toBeGreaterThanOrEqual(1);
    expect(await ask(limits, 'v91', '203.0.113.9')).toBe('ok');
  });
  it('refuses a question of an address that asked its questions of the UTC day, whoever asks it, without a write', async () => {
    const { limits, table, clock } = setup({ perAddressDay: 3 });
    const add = vi.spyOn(table, 'addToItem');
    for (let i = 1; i <= 3; i++) expect(await ask(limits, `v${i}`), `question ${i}`).toBe('ok');
    const writes = add.mock.calls.length;
    const refused = await limits.admit('v4', ADDRESS);
    // the words of the day limit and the time until midnight UTC: 12 hours from noon
    expect(refused).toEqual({ ok: false, reason: 'daily-limit', retryAfterSec: 12 * 3600 });
    expect(add.mock.calls.length).toBe(writes);
    expect((await limits.usage()).questions).toBe(3);
    // another address is not refused for it, and the site's day is not marked as full
    expect(await ask(limits, 'v4', '203.0.113.9')).toBe('ok');
    // ten minutes later the short window is new and the day is not
    clock.now += 600;
    expect(await ask(limits, 'v5')).toBe('daily-limit');
    clock.now = DAY19 + 86_400;
    expect(await ask(limits, 'v5')).toBe('ok');
  });
  it('says rate-limited while the short window of the address is full, and daily-limit after it', async () => {
    const { limits, clock } = setup({ perAddress: 2, perAddressDay: 2 });
    expect(await ask(limits, 'v1')).toBe('ok');
    expect(await ask(limits, 'v2')).toBe('ok');
    expect(await ask(limits, 'v3')).toBe('rate-limited');
    clock.now += 600;
    expect(await ask(limits, 'v3')).toBe('daily-limit');
  });
  it('tells an address refused one second before midnight UTC to wait one second', async () => {
    const { limits, clock } = setup({ perAddressDay: 1 });
    clock.now = DAY19 + 86_399;
    expect(await ask(limits, 'v1')).toBe('ok');
    expect(await limits.admit('v2', ADDRESS)).toEqual({ ok: false, reason: 'daily-limit', retryAfterSec: 1 });
    clock.now = DAY19 + 86_400;
    expect(await ask(limits, 'v2')).toBe('ok');
  });
  it('does not count on the day of an address a question the failing table refused', async () => {
    const { limits, table } = setup({ perAddressDay: 1 });
    vi.spyOn(table, 'addToItem').mockRejectedValueOnce(new Error('table down'));
    expect(await ask(limits, 'v1')).toBe('unavailable');
    expect(await ask(limits, 'v1')).toBe('ok');
    expect(await ask(limits, 'v2')).toBe('daily-limit');
  });
  it('answers one question of a visitor at a time', async () => {
    const { limits } = setup();
    const first = await limits.admit('v1', ADDRESS);
    if (!first.ok) throw new Error(first.reason);
    expect(await limits.admit('v1', ADDRESS)).toMatchObject({ ok: false, reason: 'busy' });
    expect(await limits.admit('v1', '203.0.113.9')).toMatchObject({ ok: false, reason: 'busy' });
    await first.done(1);
    expect(await ask(limits, 'v1')).toBe('ok');
  });
  it('does not count a question that was refused as busy', async () => {
    const { limits } = setup({ perVisitor: 3 });
    const first = await limits.admit('v1', ADDRESS);
    if (!first.ok) throw new Error(first.reason);
    for (let i = 0; i < 10; i++) expect(await ask(limits, 'v1')).toBe('busy');
    await first.done(1);
    expect(await ask(limits, 'v1')).toBe('ok');
    expect(await ask(limits, 'v1')).toBe('ok');
    expect(await ask(limits, 'v1')).toBe('rate-limited');
  });
  it('keeps eight streams open in one Pod and refuses the ninth', async () => {
    const { limits } = setup();
    const open = [];
    for (let i = 1; i <= 8; i++) {
      const admitted = await limits.admit(`v${i}`, `198.51.100.${i}`);
      if (!admitted.ok) throw new Error(`${i}: ${admitted.reason}`);
      open.push(admitted);
    }
    const ninth = await limits.admit('v9', '198.51.100.9');
    expect(ninth).toMatchObject({ ok: false, reason: 'busy' });
    if (!ninth.ok) expect(ninth.retryAfterSec).toBeGreaterThanOrEqual(1);
    await open[0]?.done(1);
    expect(await ask(limits, 'v9', '198.51.100.9')).toBe('ok');
  });
  it('lets exactly the limit of the day through when two Pods count in one table', async () => {
    const table = new MemoryTableStore();
    const a = setup({ perDay: 5 }, table).limits;
    const b = setup({ perDay: 5 }, table).limits;
    const results: string[] = [];
    for (let i = 0; i < 10; i++) results.push(await ask(i % 2 === 0 ? a : b, `v${i}`, `198.51.100.${i}`));
    expect(results.filter((r) => r === 'ok')).toHaveLength(5);
    expect(results.slice(5)).toEqual(['daily-limit', 'daily-limit', 'daily-limit', 'daily-limit', 'daily-limit']);
    expect((await a.usage()).questions).toBe(5);
  });
  it('writes nothing to the table once the limit of the day is reached, and counts again the next day', async () => {
    const { limits, table, clock } = setup({ perDay: 2 });
    const add = vi.spyOn(table, 'addToItem');
    const questions = () => add.mock.calls.filter((call) => call[2] === 'questions').length;
    expect(await ask(limits, 'v1')).toBe('ok');
    expect(await ask(limits, 'v2')).toBe('ok');
    expect(questions()).toBe(2);
    const refused = await limits.admit('v3', ADDRESS);
    expect(refused).toMatchObject({ ok: false, reason: 'daily-limit' });
    // until midnight UTC: 12 hours from noon
    if (!refused.ok) expect(refused.retryAfterSec).toBe(12 * 3600);
    expect(await ask(limits, 'v4')).toBe('daily-limit');
    expect(questions()).toBe(2);
    // a refusal of the day does not hold the visitor's place
    clock.now = DAY19 + 86_400 + 5;
    expect(await ask(limits, 'v3')).toBe('ok');
    expect(questions()).toBe(3);
    expect(add.mock.calls.at(-2)?.slice(0, 4)).toEqual([PK_CHAT_USAGE, chatUsageSk('2026-12-20'), 'questions', 1]);
  });
  it('gives the item of a day an end 90 days later, so the table drops it by itself', async () => {
    const { limits, table } = setup();
    const add = vi.spyOn(table, 'addToItem');
    expect(await ask(limits, 'v1', ADDRESS, 2)).toBe('ok');
    expect(add.mock.calls[0]).toEqual([PK_CHAT_USAGE, chatUsageSk('2026-12-19'), 'questions', 1, { ttl: NOON + 90 * 86_400 }]);
    expect(add.mock.calls[1]).toEqual([PK_CHAT_USAGE, chatUsageSk('2026-12-19'), 'calls', 2, { ttl: NOON + 90 * 86_400 }]);
    expect(await table.getItem<{ ttl?: number }>(PK_CHAT_USAGE, chatUsageSk('2026-12-19'))).toMatchObject({ questions: 1, calls: 2, ttl: NOON + 90 * 86_400 });
  });
  it('refuses when the counter cannot be written, and holds no stream for it', async () => {
    const { limits, table } = setup();
    const add = vi.spyOn(table, 'addToItem').mockRejectedValueOnce(new Error('table down'));
    const refused = await limits.admit('v1', ADDRESS);
    expect(refused).toMatchObject({ ok: false, reason: 'unavailable' });
    if (!refused.ok) expect(refused.retryAfterSec).toBeGreaterThanOrEqual(1);
    expect(add).toHaveBeenCalledTimes(1);
    expect(await ask(limits, 'v1')).toBe('ok');
  });
  it('counts the model calls when a question ends, once, and never throws', async () => {
    const { limits, table } = setup();
    const first = await limits.admit('v1', ADDRESS);
    if (!first.ok) throw new Error(first.reason);
    await first.done(2);
    await first.done(2);
    expect(await ask(limits, 'v2', ADDRESS, 3)).toBe('ok');
    expect(await limits.usage()).toEqual({ enabled: true, day: '2026-12-19', questions: 2, limit: 2000, calls: 5 });

    const second = await limits.admit('v1', ADDRESS);
    if (!second.ok) throw new Error(second.reason);
    vi.spyOn(table, 'addToItem').mockRejectedValueOnce(new Error('table down'));
    await expect(second.done(1)).resolves.toBeUndefined();
    // the stream is given back although the count was lost
    expect(await ask(limits, 'v1')).toBe('ok');
  });
  it('reports the usage of today: zero without an item, the day in UTC, and whether the chat is on', async () => {
    const { limits, clock } = setup({ enabled: false, perDay: 7 });
    expect(await limits.usage()).toEqual({ enabled: false, day: '2026-12-19', questions: 0, limit: 7, calls: 0 });
    clock.now = DAY19 + 86_399;
    expect((await limits.usage()).day).toBe('2026-12-19');
    clock.now = DAY19 + 86_400;
    expect((await limits.usage()).day).toBe('2026-12-20');
  });
  it('never reports more questions than the limit, although a refused one was counted in the table', async () => {
    const table = new MemoryTableStore();
    const a = setup({ perDay: 1 }, table).limits;
    const b = setup({ perDay: 1 }, table).limits;
    expect(await ask(a, 'v1')).toBe('ok');
    expect(await ask(b, 'v2')).toBe('daily-limit');
    expect((await a.usage()).questions).toBe(1);
  });
});
