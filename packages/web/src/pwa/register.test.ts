import { renderHook } from '@testing-library/react';
import { act } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { resetBrowser, stubApi } from '../testing/dom.js';

type Options = { onNeedRefresh?: () => void; onOfflineReady?: () => void };
const sw = vi.hoisted(() => ({ calls: [] as Options[], update: vi.fn(async (_reload?: boolean) => {}) }));
vi.mock('virtual:pwa-register', () => ({
  registerSW(options: Options) {
    sw.calls.push(options);
    return sw.update;
  },
}));

/** a stand-in for navigator.serviceWorker: the page only listens to its messages */
function fakeWorker() {
  const target = new EventTarget();
  return Object.assign(target, {
    post(data: unknown) {
      target.dispatchEvent(new MessageEvent('message', { data }));
    },
  });
}

async function load(opts: { worker?: ReturnType<typeof fakeWorker> | null } = {}) {
  vi.resetModules();
  resetBrowser('/');
  sw.calls.length = 0;
  sw.update.mockClear();
  if (opts.worker === null) Reflect.deleteProperty(window.navigator, 'serviceWorker');
  else Object.defineProperty(window.navigator, 'serviceWorker', { value: opts.worker ?? fakeWorker(), configurable: true });
  return import('./register.js');
}

beforeEach(() => void vi.useFakeTimers());
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  Reflect.deleteProperty(window.navigator, 'serviceWorker');
});

describe('registerPwa', () => {
  it('registers the service worker once, however often it is called', async () => {
    const pwa = await load();
    pwa.registerPwa();
    pwa.registerPwa();
    expect(sw.calls).toHaveLength(1);
  });
  it('does nothing in a browser without service workers', async () => {
    const pwa = await load({ worker: null });
    pwa.registerPwa();
    expect(sw.calls).toHaveLength(0);
    expect(pwa.updateState().available).toBe(false);
  });
  it('reports a new version when the service worker has one waiting', async () => {
    const pwa = await load();
    const seen: boolean[] = [];
    pwa.subscribeUpdate(() => seen.push(pwa.updateState().available));
    pwa.registerPwa();
    expect(pwa.updateState().available).toBe(false);
    sw.calls[0]?.onNeedRefresh?.();
    expect(pwa.updateState().available).toBe(true);
    expect(seen).toEqual([true]);
  });
  it('switches to the new version and reloads on request', async () => {
    const pwa = await load();
    pwa.registerPwa();
    sw.calls[0]?.onNeedRefresh?.();
    pwa.applyUpdate();
    expect(sw.update).toHaveBeenCalledWith(true);
  });
  it('shows the notice once: a dismissed one does not come back for the same page', async () => {
    const pwa = await load();
    pwa.registerPwa();
    sw.calls[0]?.onNeedRefresh?.();
    pwa.dismissUpdate();
    expect(pwa.updateState().available).toBe(false);
    sw.calls[0]?.onNeedRefresh?.();
    expect(pwa.updateState().available).toBe(false);
  });
  it('asks again for a resource when the service worker stored a newer answer of it', async () => {
    const worker = fakeWorker();
    const pwa = await load({ worker });
    const asked = stubApi({ '/api/catalog/instances': { builtAt: 1, specs: {}, regions: {} } });
    // a component on screen uses the resource
    const { useResource } = await import('../app/useResource.js');
    const used = renderHook(() => useResource('/api/catalog/instances'));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(asked).toEqual(['/api/catalog/instances']);

    pwa.registerPwa();
    await act(async () => {
      worker.post({ type: 'CACHE_UPDATED', meta: 'workbox-broadcast-update', payload: { cacheName: 'sm-data', updatedURL: `${location.origin}/api/catalog/instances` } });
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(asked).toEqual(['/api/catalog/instances', '/api/catalog/instances']);

    // other messages, other caches and addresses of another origin change nothing
    worker.post({ type: 'CACHE_UPDATED', meta: 'workbox-broadcast-update', payload: { cacheName: 'other', updatedURL: `${location.origin}/api/catalog/instances` } });
    worker.post({ type: 'CACHE_UPDATED', meta: 'workbox-broadcast-update', payload: { cacheName: 'sm-data', updatedURL: 'https://other.example/api/catalog/instances' } });
    worker.post({ type: 'SOMETHING_ELSE' });
    worker.post(null);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(asked).toHaveLength(2);
    used.unmount();
  });
  it('keeps the browser from showing its own install banner', async () => {
    const pwa = await load();
    pwa.registerPwa();
    const event = new Event('beforeinstallprompt', { cancelable: true });
    window.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(true);
  });
});

describe('clearDataCache', () => {
  it('deletes the cache of API answers', async () => {
    const pwa = await load();
    const remove = vi.fn(async () => true);
    vi.stubGlobal('caches', { delete: remove });
    await pwa.clearDataCache();
    expect(remove).toHaveBeenCalledWith('sm-data');
  });
  it('resolves when the browser has no cache storage or refuses', async () => {
    const pwa = await load();
    vi.stubGlobal('caches', undefined);
    await expect(pwa.clearDataCache()).resolves.toBeUndefined();
    vi.stubGlobal('caches', { delete: vi.fn(async () => Promise.reject(new Error('denied'))) });
    await expect(pwa.clearDataCache()).resolves.toBeUndefined();
  });
});
