import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import type { PresenceResponse } from '@spot-monitor/shared';
import { PK_VISITOR_META, PK_VISITOR_SEEN, SK_VISITOR_TOTAL, visitorOnlinePk } from '@spot-monitor/store';
import type { TableStore } from '@spot-monitor/store';
import { RateWindow } from '../plugins/rateLimit.js';
import { Reuse } from './reuse.js';

// Who is on the site now and how many browsers have ever been, after apps/aws-news. A browser is
// told apart by a signed first-party cookie; the table holds a hash of its id and no address.

export const VISITOR_COOKIE = 'sm_visitor';
/** The cookie travels with the requests of the count and with no other. */
export const VISITOR_PATH = '/api/presence';
export const VISITOR_TTL_SEC = 365 * 86400;
/** A browser is online while its last signal is younger than this. The page signals every 30 seconds. */
export const ACTIVE_WINDOW_SEC = 90;

/** signals of one visitor closer together than this are not written again */
const BEAT_GAP_SEC = 20;
/** the two numbers are read from the table once in this many seconds, per Pod */
const SNAPSHOT_REUSE_SEC = 10;
/** new visitors counted for one address in an hour: an office behind one address fits, a script that drops its cookies does not get far */
const NEW_PER_ADDRESS = { limit: 30, windowSec: 3600 };
/** new visitors counted by one Pod in a minute: the bound on what a flood can write */
const NEW_PER_POD = { limit: 120, windowSec: 60 };
/** a seen item outlives its cookie by a month and then expires */
const SEEN_TTL_SEC = VISITOR_TTL_SEC + 35 * 86400;
const ONLINE_TTL_SEC = 600;
/** visitors this Pod remembers between signals */
const REMEMBERED = 50_000;
const VERSION = 'v1';
const ID = /^[0-9a-f]{32}$/;

export interface Presence {
  /** A new cookie value: version, issue time, a random id and their signature. */
  issue(): string;
  /** The visitor of a cookie value, as the hash the table stores; null when this app did not sign the value or it is too old. */
  visitorOf(cookie: string | undefined): string | null;
  /** Records that the visitor is here now, and counts a visitor seen for the first time. */
  beat(visitor: string, address: string): Promise<void>;
  snapshot(): Promise<PresenceResponse>;
}

export function createPresence(o: { table: TableStore; key: Buffer; now(): number }): Presence {
  const { table, now } = o;
  // not the key of the session cookie itself: a value signed for one purpose never passes for the other
  const key = createHmac('sha256', o.key).update('spot-monitor visitor cookie').digest();
  const sign = (body: string): string => createHmac('sha256', key).update(body).digest('base64url');

  /** visitor -> its last written signal; a visitor in here has its seen item */
  const beats = new Map<string, number>();
  const perAddress = new RateWindow({ ...NEW_PER_ADDRESS, now });
  const perPod = new RateWindow({ ...NEW_PER_POD, now, maxKeys: 1 });
  const reuse = new Reuse<PresenceResponse>({ ttlSec: SNAPSHOT_REUSE_SEC, maxEntries: 1, now });
  /** bumped when a count changed, so the next snapshot is read again */
  let version = 0;

  function forget(): void {
    if (beats.size <= REMEMBERED) return;
    const oldest = now() - ACTIVE_WINDOW_SEC;
    for (const [visitor, at] of beats) if (at < oldest) beats.delete(visitor);
    if (beats.size > REMEMBERED) beats.clear();
  }

  async function read(): Promise<PresenceResponse> {
    const at = now();
    const minute = Math.floor(at / 60);
    // 90 seconds reach into three minute partitions at most
    const [total, ...online] = await Promise.all([
      table.getItem<{ n?: number; since?: number }>(PK_VISITOR_META, SK_VISITOR_TOTAL),
      ...[minute, minute - 1, minute - 2].map((m) => table.queryItems<{ at?: number }>(visitorOnlinePk(m))),
    ]);
    const active = new Set<string>();
    for (const item of online.flat()) {
      if (typeof item.at === 'number' && item.at > at - ACTIVE_WINDOW_SEC) active.add(item.sk);
    }
    return { active: active.size, total: total?.n ?? 0, since: total?.since ?? null, asOf: at, windowSec: ACTIVE_WINDOW_SEC };
  }

  return {
    issue() {
      const body = `${VERSION}.${now()}.${randomBytes(16).toString('hex')}`;
      return `${body}.${sign(body)}`;
    },

    visitorOf(cookie) {
      if (typeof cookie !== 'string' || cookie.length > 200) return null;
      const [ver, issued, id, mac, ...rest] = cookie.split('.');
      if (ver !== VERSION || !issued || !id || !mac || rest.length > 0 || !/^\d{1,12}$/.test(issued) || !ID.test(id)) return null;
      const expected = Buffer.from(sign(`${ver}.${issued}.${id}`));
      const given = Buffer.from(mac);
      if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null;
      const age = now() - Number(issued);
      if (age > VISITOR_TTL_SEC || age < -300) return null;
      return createHash('sha256').update(id).digest('hex').slice(0, 32);
    },

    async beat(visitor, address) {
      const at = now();
      const last = beats.get(visitor);
      if (last !== undefined && at - last < BEAT_GAP_SEC) return;
      if (last === undefined) {
        // a visitor this Pod does not know may be new: a flood of new cookies stops here, before it writes
        if (perAddress.full(address) || perPod.full('pod')) return;
        // the places are taken before the write: requests that arrive together would otherwise
        // all pass a limit that none of them has counted yet
        perAddress.hit(address);
        perPod.hit('pod');
        let added = false;
        try {
          added = await table.putItemIfAbsent(PK_VISITOR_SEEN, visitor, { at, ttl: at + SEEN_TTL_SEC });
        } finally {
          // a browser the table already knows, or a write that failed, used no place
          if (!added) {
            perAddress.release(address, at);
            perPod.release('pod', at);
          }
        }
        if (added) await table.addToItem(PK_VISITOR_META, SK_VISITOR_TOTAL, 'n', 1, { since: at });
        version++;
      }
      await table.putItem(visitorOnlinePk(Math.floor(at / 60)), visitor, { at, ttl: at + ONLINE_TTL_SEC });
      beats.set(visitor, at);
      forget();
    },

    snapshot() {
      return reuse.get(String(version), read);
    },
  };
}
