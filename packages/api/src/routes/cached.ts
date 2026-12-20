import { gunzipSync } from 'node:zlib';
import type { FastifyReply, FastifyRequest } from 'fastify';
import type { CachedObject } from '../data/objectCache.js';

const stripEtag = (value: string): string => value.trim().replace(/^W\//, '').replaceAll('"', '');

function acceptsGzip(header: string | undefined): boolean {
  if (!header) return false;
  return header.split(',').some((part) => {
    const [coding = '', ...params] = part.trim().toLowerCase().split(';');
    if (coding.trim() !== 'gzip' && coding.trim() !== '*') return false;
    const q = params.map((p) => p.trim()).find((p) => p.startsWith('q='));
    return q === undefined || Number(q.slice(2)) > 0;
  });
}

/**
 * Sends a cached gzip JSON object. The stored bytes go out as they are when the client accepts
 * gzip. The ETag is the store's, so the browser and the service worker can ask again with
 * If-None-Match; X-Data-Age is the number of seconds since the object was built.
 */
export function sendCached(request: FastifyRequest, reply: FastifyReply, cached: CachedObject, now: number): FastifyReply {
  const etag = `"${stripEtag(cached.etag)}"`;
  reply.header('etag', etag).header('cache-control', 'private, no-cache').header('vary', 'Accept-Encoding');
  const builtAt = Number(cached.metadata['built-at']);
  if (Number.isFinite(builtAt) && builtAt > 0) reply.header('x-data-age', String(Math.max(0, now - builtAt)));

  const ifNoneMatch = request.headers['if-none-match'];
  if (ifNoneMatch !== undefined) {
    const wanted = ifNoneMatch.split(',').map(stripEtag);
    if (wanted.includes('*') || wanted.includes(stripEtag(cached.etag))) return reply.code(304).send();
  }

  reply.type('application/json; charset=utf-8');
  if (acceptsGzip(request.headers['accept-encoding'])) return reply.header('content-encoding', 'gzip').send(cached.body);
  return reply.send(gunzipSync(cached.body));
}
