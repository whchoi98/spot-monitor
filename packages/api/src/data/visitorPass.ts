import { createHmac, timingSafeEqual } from 'node:crypto';

// The visitor cookie travels with /api/presence only. A route elsewhere that counts by visitor
// (the chat, the forecast explanation) is shown a pass instead: a short-lived signed value the
// page fetches from /api/presence/pass and sends in the header `x-visitor-pass`.

export const VISITOR_PASS_HEADER = 'x-visitor-pass';
export const VISITOR_PASS_TTL_SEC = 600;

const VERSION = 'p1';
const VISITOR = /^[0-9a-f]{32}$/;
const MAX_LENGTH = 200;

export interface VisitorPass {
  /** A pass for the visitor (the hash the table stores): version, expiry, visitor and their signature. `exp` is epoch seconds. */
  issue(visitor: string): { pass: string; exp: number };
  /** The visitor of a pass; null when this app did not sign the value or it has run out. Never throws. */
  visitorOf(pass: string | undefined): string | null;
}

/** Keeps no state: an instance with the same key, in this Pod or another, reads what this one issued. */
export function createVisitorPass(o: { key: Buffer; now(): number; ttlSec?: number }): VisitorPass {
  const { now } = o;
  const ttlSec = o.ttlSec ?? VISITOR_PASS_TTL_SEC;
  // not the key of the visitor cookie or of the session: a value signed for one purpose never passes for another
  const key = createHmac('sha256', o.key).update('visitor-pass').digest();
  const sign = (body: string): string => createHmac('sha256', key).update(body).digest('base64url');

  return {
    issue(visitor) {
      const exp = now() + ttlSec;
      const body = `${VERSION}.${exp}.${visitor}`;
      return { pass: `${body}.${sign(body)}`, exp };
    },

    visitorOf(pass) {
      if (typeof pass !== 'string' || pass.length > MAX_LENGTH) return null;
      const [ver, exp, visitor, mac, ...rest] = pass.split('.');
      if (ver !== VERSION || !exp || !visitor || !mac || rest.length > 0 || !/^\d{1,12}$/.test(exp) || !VISITOR.test(visitor)) return null;
      const expected = Buffer.from(sign(`${ver}.${exp}.${visitor}`));
      const given = Buffer.from(mac);
      if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null;
      return Number(exp) > now() ? visitor : null;
    },
  };
}
