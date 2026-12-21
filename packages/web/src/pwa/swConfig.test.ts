import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { ko } from '@spot-monitor/shared';
import css from '../styles/tokens.css?raw';
import { DATA_CACHE, manifest, navigateFallbackDenylist, precacheGlobs, runtimeCaching } from './swConfig.js';

const ORIGIN = 'https://app.example';
/** packages/web/public, where the build takes the icons from */
const PUBLIC_DIR = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'public');

type Rule = (typeof runtimeCaching)[number];

/**
 * The rule the service worker would use for a GET of this path, the way Workbox picks it: the first
 * whose pattern matches the whole address; for another origin the match has to start at its first character.
 */
function ruleFor(path: string, sameOrigin = true): Rule | undefined {
  const url = new URL(path, sameOrigin ? ORIGIN : 'https://other.example');
  return runtimeCaching.find(({ urlPattern }) => {
    if (!(urlPattern instanceof RegExp)) throw new Error('a pattern that is not a regular expression would be written into the service worker as text');
    const match = urlPattern.exec(url.href);
    return match != null && (sameOrigin || match.index === 0);
  });
}

/** A token of the dark theme: the theme the app starts in. */
function darkToken(name: string): string {
  const block = /html\[data-theme="dark"\]\s*\{([^}]*)\}/.exec(css)?.[1] ?? '';
  const value = new RegExp(`${name}\\s*:\\s*([^;]+);`).exec(block)?.[1]?.trim();
  if (!value) throw new Error(`no ${name} in the dark theme`);
  return value;
}

/** Width and height of a PNG, from its IHDR chunk. */
function pngSize(file: string): { width: number; height: number } {
  const bytes = readFileSync(file);
  expect(bytes.subarray(1, 4).toString('latin1')).toBe('PNG');
  return { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) };
}

describe('runtimeCaching', () => {
  it.each(['/api/chat', '/api/presence/pass'])('has no rule for %s: a question, its answer and a visitor pass are never stored', (path) => {
    expect(ruleFor(path)).toBeUndefined();
    expect(ruleFor(`${path}?x=1`)).toBeUndefined();
    // and no rule is for anything but reading
    for (const rule of runtimeCaching) expect(rule.method ?? 'GET').toBe('GET');
  });
  it.each(['/api/snapshot/us-east-1', '/api/snapshot/ap-northeast-2', '/api/catalog/instances', '/api/catalog/models'])('answers %s from the cache first and refreshes it behind', (path) => {
    const rule = ruleFor(path);
    expect(rule?.handler).toBe('StaleWhileRevalidate');
    expect(rule?.options?.cacheName).toBe('sm-data');
    expect(DATA_CACHE).toBe('sm-data');
  });
  it('stores only answers with status 200, so an expired session or an error is never served again', () => {
    expect(ruleFor('/api/snapshot/us-east-1')?.options?.cacheableResponse).toEqual({ statuses: [200] });
  });
  it('tells the page when the stored answer changed, and does not keep data for ever', () => {
    const options = ruleFor('/api/catalog/instances')?.options;
    expect(options?.broadcastUpdate).toBeDefined();
    expect(options?.expiration?.maxEntries).toBeGreaterThanOrEqual(5);
    expect(options?.expiration?.maxAgeSeconds).toBeLessThanOrEqual(7 * 86400);
  });
  it.each(['/api/chat', '/api/forecast', '/api/me', '/api/presence', '/api/status', '/api/series?kind=price&region=us-east-1&type=m7g.large&days=14', '/auth/login', '/auth/logout', '/healthz', '/api/snapshot', '/api/catalog/models/x', '/api/catalog/modelsx', '/api/catalog/instancesx'])(
    'leaves %s to the network',
    (path) => {
      const rule = ruleFor(path);
      expect(rule === undefined || rule.handler === 'NetworkOnly').toBe(true);
    },
  );
  it.each(['/api/forecast/explain', '/api/presence/pass'])('has no rule for %s: what a visitor asks for with a pass is never answered from a cache', (path) => {
    expect(ruleFor(path)).toBeUndefined();
  });
  it('does not touch a request to another origin', () => {
    expect(ruleFor('/api/snapshot/us-east-1', false)).toBeUndefined();
  });
});

describe('navigateFallbackDenylist', () => {
  const denied = (path: string) => navigateFallbackDenylist.some((pattern) => pattern.test(path));

  it.each(['/api/x', '/api/status', '/auth/login', '/auth/callback?code=1', '/auth/logout', '/healthz'])('sends a page load of %s to the server', (path) => {
    expect(denied(path)).toBe(true);
  });
  it.each(['/', '/collect', '/gpu', '/apiary', '/authors'])('answers a page load of %s with the stored app', (path) => {
    expect(denied(path)).toBe(false);
  });
});

describe('precacheGlobs', () => {
  it('stores the scripts, styles, page, fonts and icons of the app', () => {
    const all = precacheGlobs.join(' ');
    for (const ext of ['js', 'css', 'html', 'woff2', 'png']) expect(all).toContain(ext);
  });
});

describe('manifest', () => {
  it('opens as a window of its own, from the root of the app', () => {
    expect(manifest.display).toBe('standalone');
    expect(manifest.start_url).toBe('/');
    expect(manifest.scope).toBe('/');
  });
  it('carries the name and the description of the app', () => {
    expect(manifest.name).toBe(ko['app.name']);
    expect(manifest.short_name).toBe(ko['app.name']);
    expect((manifest.short_name ?? '').length).toBeLessThanOrEqual(12);
    expect(manifest.description).toBe(ko['app.description']);
    expect(manifest.lang).toBe('ko');
  });
  it('takes its colors from the theme the app starts in: the bar color and the page color', () => {
    expect(manifest.theme_color).toBe(darkToken('--surface'));
    expect(manifest.background_color).toBe(darkToken('--bg'));
  });
  it('gives the page the same bar color and preloads the two weights of the body font', () => {
    const page = readFileSync(join(PUBLIC_DIR, '..', 'index.html'), 'utf8');
    expect(/<meta name="theme-color" content="([^"]+)"/.exec(page)?.[1]).toBe(darkToken('--surface'));
    expect([...page.matchAll(/rel="preload" href="([^"]+)"/g)].map((m) => m[1])).toEqual([
      '/src/assets/fonts/text-regular.woff2',
      '/src/assets/fonts/text-semibold.woff2',
    ]);
  });
  it('has icons of 192 and 512 pixels and a maskable one of 512', () => {
    const icons = manifest.icons ?? [];
    const plain = icons.filter((icon) => (icon.purpose ?? 'any') === 'any').map((icon) => icon.sizes);
    expect(plain).toEqual(expect.arrayContaining(['192x192', '512x512']));
    expect(icons.filter((icon) => icon.purpose === 'maskable').map((icon) => icon.sizes)).toEqual(['512x512']);
    for (const icon of icons) expect(icon.type).toBe('image/png');
  });
  it('names icon files that exist with the size they declare', () => {
    for (const icon of manifest.icons ?? []) {
      expect(icon.src.startsWith('/icons/')).toBe(true);
      const [width, height] = (icon.sizes ?? '').split('x').map(Number);
      expect(pngSize(join(PUBLIC_DIR, icon.src))).toEqual({ width, height });
    }
  });
});
