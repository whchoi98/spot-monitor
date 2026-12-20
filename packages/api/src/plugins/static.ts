import { existsSync } from 'node:fs';
import { join, resolve, sep } from 'node:path';
import fastifyStatic from '@fastify/static';
import type { FastifyInstance } from 'fastify';

const IMMUTABLE = 'public, max-age=31536000, immutable';
const REVALIDATE = 'no-cache';

/**
 * Serves the built web app. Files under /assets have a content hash in their name and are cached
 * for a year; everything else (index.html, the service worker, the manifest) is revalidated.
 * A page path that is not a file gets index.html, so a reload on /gpu works. API and login paths
 * and anything that does not ask for HTML get 404 JSON.
 */
export async function registerStatic(app: FastifyInstance, staticDir: string): Promise<void> {
  const root = resolve(staticDir);
  const assets = join(root, 'assets') + sep;
  const hasApp = existsSync(join(root, 'index.html'));
  if (hasApp) {
    await app.register(fastifyStatic, {
      root,
      wildcard: true,
      cacheControl: false,
      setHeaders(reply, path) {
        reply.header('cache-control', path.startsWith(assets) ? IMMUTABLE : REVALIDATE);
      },
    });
  }

  app.setNotFoundHandler(async (request, reply) => {
    const path = request.url.split('?')[0] ?? '';
    const lastSegment = path.slice(path.lastIndexOf('/') + 1);
    const isPage =
      hasApp &&
      request.method === 'GET' &&
      !path.startsWith('/api/') &&
      !path.startsWith('/auth/') &&
      !lastSegment.includes('.') &&
      (request.headers.accept ?? '').includes('text/html');
    if (isPage) return reply.header('cache-control', REVALIDATE).sendFile('index.html');
    return reply.code(404).send({ error: 'not-found' });
  });
}
