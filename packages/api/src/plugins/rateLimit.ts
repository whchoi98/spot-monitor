import type { FastifyInstance } from 'fastify';

/**
 * The address of the viewer. CloudFront appends the viewer's address to X-Forwarded-For and the
 * load balancer appends the address of CloudFront, so the viewer is the second value from the
 * right; whatever a client sent itself stands further left and is not read. Without two values
 * (a local run) it is the address of the connection.
 */
export function clientAddress(request: { headers: Record<string, string | string[] | undefined>; ip: string }): string {
  const raw = request.headers['x-forwarded-for'];
  const parts = (Array.isArray(raw) ? raw.join(',') : (raw ?? ''))
    .split(',')
    .map((part) => part.trim())
    .filter(Boolean);
  return parts.length >= 2 ? (parts[parts.length - 2] as string) : request.ip;
}

export interface RateWindowOptions {
  /** requests of one key in one window */
  limit: number;
  windowSec: number;
  /** epoch seconds */
  now(): number;
  /** keys counted in one window; a key beyond that is not counted and not refused */
  maxKeys?: number;
}

const MAX_REPORTED = 1000;

/** Counts per key in windows of a fixed length. A new window starts every count at zero. */
export class RateWindow {
  private window = -1;
  private readonly counts = new Map<string, number>();
  private readonly maxKeys: number;
  private reportedWindow = -1;
  private readonly reported = new Set<string>();

  constructor(private readonly o: RateWindowOptions) {
    this.maxKeys = o.maxKeys ?? 20_000;
  }

  /** True when the key has used up its limit in the window that is running. Counts nothing. */
  full(key: string): boolean {
    if (Math.floor(this.o.now() / this.o.windowSec) !== this.window) return false;
    return (this.counts.get(key) ?? 0) >= this.o.limit;
  }

  /** Counts one request of the key. 0 when it is within the limit, otherwise the seconds until the window ends. */
  hit(key: string): number {
    const now = this.o.now();
    const window = Math.floor(now / this.o.windowSec);
    if (window !== this.window) {
      this.window = window;
      this.counts.clear();
    }
    const count = this.counts.get(key);
    if (count === undefined && this.counts.size >= this.maxKeys) return 0;
    if ((count ?? 0) >= this.o.limit) return Math.max(1, (window + 1) * this.o.windowSec - now);
    this.counts.set(key, (count ?? 0) + 1);
    return 0;
  }

  /**
   * True the first time a key is refused in a window: the one refusal worth a log line. The
   * refusals of 1,000 keys are reported in one window and no more.
   */
  firstRefusal(key: string): boolean {
    const window = Math.floor(this.o.now() / this.o.windowSec);
    if (window !== this.reportedWindow) {
      this.reportedWindow = window;
      this.reported.clear();
    }
    if (this.reported.has(key) || this.reported.size >= MAX_REPORTED) return false;
    this.reported.add(key);
    return true;
  }

  /**
   * Gives back a place taken with `hit` at the time `takenAt`, for a request that turned out not
   * to need it. A place of a window that is over is gone with that window.
   */
  release(key: string, takenAt: number): void {
    if (Math.floor(takenAt / this.o.windowSec) !== this.window) return;
    const count = this.counts.get(key);
    if (count === undefined) return;
    if (count <= 1) this.counts.delete(key);
    else this.counts.set(key, count - 1);
  }
}

/** onRequest hook of the /api scope: an address that asks more often than the limit gets 429 until the minute ends. */
export function registerRateLimit(api: FastifyInstance, o: RateWindowOptions): void {
  const window = new RateWindow(o);
  api.addHook('onRequest', async (request, reply) => {
    const address = clientAddress(request);
    const wait = window.hit(address);
    if (wait === 0) return undefined;
    // the address is logged only here: it is what an operator needs to see who is flooding the API.
    // One line per address and minute, however many requests are refused
    if (window.firstRefusal(address)) request.log.warn({ address }, 'request limit reached');
    return reply.code(429).header('retry-after', String(wait)).header('cache-control', 'no-store').send({ error: 'rate-limited' });
  });
}
