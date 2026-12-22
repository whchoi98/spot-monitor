import { dayKey, type ChatUsage } from '@spot-monitor/shared';
import { PK_CHAT_USAGE, chatUsageSk, type TableStore } from '@spot-monitor/store';
import type { Config } from '../config.js';
import { RateWindow } from '../plugins/rateLimit.js';

// Who may ask the chat, and how often. Every question costs a model call that is paid for, so the
// limits are checked before the model is asked and a check that cannot be made refuses the question.

/** How long a refused browser should wait: a stream of this visitor or Pod ends soon; a table that failed may be back. */
const BUSY_RETRY_SEC = 5;
const UNAVAILABLE_RETRY_SEC = 30;
const DAY_SEC = 86_400;
/** The item of a day is kept this long and then dropped by the table: nothing reads a day that old. */
const USAGE_TTL_SEC = 90 * DAY_SEC;

export interface Refusal {
  ok: false;
  /**
   * busy: this visitor has a question open, or the Pod streams as many answers as it may;
   * rate-limited: the visitor or the address used up its window; daily-limit: the questions of the
   * day are used up, the site's or this address's; unavailable: the count of the day could not be written.
   */
  reason: 'busy' | 'rate-limited' | 'daily-limit' | 'unavailable';
  retryAfterSec: number;
}

export interface Admitted {
  ok: true;
  /** Ends the question: gives the stream back and adds the model calls it made to the day. Call it once the answer is over, however it ended. Never throws. */
  done(calls: number): Promise<void>;
}

export interface ChatLimits {
  /** Admits one question of a visitor (the hash of the visitor pass) from an address, or says why not. Never throws. */
  admit(visitor: string, address: string): Promise<Admitted | Refusal>;
  /** Today's use of the chat. Throws when the table cannot be read. */
  usage(): Promise<ChatUsage>;
}

/**
 * The limits of the chat, in the order they are checked: one open question per visitor and
 * `maxConcurrent` open streams in this Pod, the window of the visitor, the window of the address,
 * the questions of the address in the UTC day, and the questions of the site in the UTC day. The
 * site's day is counted in the table with an atomic add, so several Pods share one count and no
 * more than the limit pass; the windows, the day of an address and the open streams are this
 * Pod's own, so an address reaches `perAddressDay` once in every Pod and starts again when a Pod
 * restarts. The address is kept in memory only. A question refused by an earlier check is not
 * counted by a later one.
 */
export function createChatLimits(o: { table: TableStore; chat: Config['chat']; now(): number }): ChatLimits {
  const { chat } = o;
  const visitors = new RateWindow({ limit: chat.perVisitor, windowSec: chat.windowSec, now: o.now });
  const addresses = new RateWindow({ limit: chat.perAddress, windowSec: chat.windowSec, now: o.now });
  /** the questions an address was admitted with in the UTC day: without it one address could use up the site's day in two hours */
  const addressDays = new RateWindow({ limit: chat.perAddressDay, windowSec: DAY_SEC, now: o.now });
  /** visitors with an open question: one stream each, so its size is the number of open streams */
  const open = new Set<string>();
  /** the day whose limit this Pod has seen reached: until it ends, a question is refused without a write */
  let fullDay: string | null = null;

  const windowEnd = (now: number): number => Math.max(1, (Math.floor(now / chat.windowSec) + 1) * chat.windowSec - now);
  const dayEnd = (now: number): number => Math.max(1, (Math.floor(now / DAY_SEC) + 1) * DAY_SEC - now);

  async function admit(visitor: string, address: string): Promise<Admitted | Refusal> {
    const now = o.now();
    if (open.has(visitor) || open.size >= chat.maxConcurrent) return { ok: false, reason: 'busy', retryAfterSec: BUSY_RETRY_SEC };
    if (visitors.full(visitor) || addresses.full(address)) return { ok: false, reason: 'rate-limited', retryAfterSec: windowEnd(now) };
    // the same answer as the site's day: the visitor waits until midnight UTC in both cases
    if (addressDays.full(address)) return { ok: false, reason: 'daily-limit', retryAfterSec: dayEnd(now) };
    const day = dayKey(now);
    if (fullDay === day) return { ok: false, reason: 'daily-limit', retryAfterSec: dayEnd(now) };

    // from here on the question is counted: a visitor who keeps asking while the table fails uses up the window
    visitors.hit(visitor);
    addresses.hit(address);
    addressDays.hit(address);
    // taken before the table is asked, so a second request of the visitor that arrives meanwhile is busy
    open.add(visitor);
    let count: number;
    try {
      count = await o.table.addToItem(PK_CHAT_USAGE, chatUsageSk(day), 'questions', 1, { ttl: now + USAGE_TTL_SEC });
    } catch {
      open.delete(visitor);
      // the short windows keep the hit; the day of the address does not, or an outage would lock the address out until midnight
      addressDays.release(address, now);
      return { ok: false, reason: 'unavailable', retryAfterSec: UNAVAILABLE_RETRY_SEC };
    }
    if (count >= chat.perDay) fullDay = day;
    if (count > chat.perDay) {
      open.delete(visitor);
      return { ok: false, reason: 'daily-limit', retryAfterSec: dayEnd(now) };
    }

    let ended = false;
    return {
      ok: true,
      async done(calls: number): Promise<void> {
        if (ended) return;
        ended = true;
        open.delete(visitor);
        if (!(calls > 0)) return;
        try {
          // on the day the question was admitted, so questions and calls of a day belong together
          await o.table.addToItem(PK_CHAT_USAGE, chatUsageSk(day), 'calls', calls, { ttl: now + USAGE_TTL_SEC });
        } catch {
          // a count that is lost changes no limit: the questions are what is limited
        }
      },
    };
  }

  async function usage(): Promise<ChatUsage> {
    const day = dayKey(o.now());
    const item = await o.table.getItem<{ questions?: number; calls?: number }>(PK_CHAT_USAGE, chatUsageSk(day));
    // a question refused at the limit was counted before it was refused: the count can stand a few above the limit
    return { enabled: chat.enabled, day, questions: Math.min(item?.questions ?? 0, chat.perDay), limit: chat.perDay, calls: item?.calls ?? 0 };
  }

  return { admit, usage };
}
