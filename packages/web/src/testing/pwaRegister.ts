// Stands in for 'virtual:pwa-register' in tests (see vitest.config.ts): nothing is registered.
// A test that needs to play the service worker's part replaces this module with vi.mock.
export function registerSW(_options?: unknown): (reloadPage?: boolean) => Promise<void> {
  return async () => {};
}
