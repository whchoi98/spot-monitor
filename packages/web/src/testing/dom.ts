import { vi } from 'vitest';

/** A small catalog answer for component tests. */
export const CATALOG = {
  builtAt: 1_797_675_600,
  regions: {},
  specs: {
    'g6e.xlarge': {
      type: 'g6e.xlarge', family: 'g6e', size: 'xlarge', vcpu: 4, memMiB: 32768, arch: ['x86_64'],
      gpu: { name: 'L40S', maker: 'NVIDIA', count: 1, memMiBEach: 46068, memMiBTotal: 46068 },
    },
    'g6e.4xlarge': {
      type: 'g6e.4xlarge', family: 'g6e', size: '4xlarge', vcpu: 16, memMiB: 131072, arch: ['x86_64'],
      gpu: { name: 'L40S', maker: 'NVIDIA', count: 1, memMiBEach: 46068, memMiBTotal: 46068 },
    },
    'm7g.large': { type: 'm7g.large', family: 'm7g', size: 'large', vcpu: 2, memMiB: 8192, arch: ['arm64'], gpu: null },
  },
};

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

/** Replaces fetch with fixed answers by path; an unknown path gets a 404. Returns the paths asked for, in order. */
export function stubApi(answers: Record<string, unknown | (() => Response)>): string[] {
  const asked: string[] = [];
  vi.stubGlobal('fetch', async (input: RequestInfo | URL) => {
    const path = String(input);
    asked.push(path);
    const answer = answers[path];
    if (answer === undefined) return json({ error: 'not-found' }, 404);
    return typeof answer === 'function' ? (answer as () => Response)() : json(answer);
  });
  return asked;
}

/** A Korean browser with a light system theme, empty storage and the given address. */
export function resetBrowser(url = '/'): void {
  localStorage.clear();
  sessionStorage.clear();
  document.documentElement.removeAttribute('data-theme');
  document.documentElement.removeAttribute('lang');
  Object.defineProperty(window.navigator, 'language', { value: 'ko-KR', configurable: true });
  history.replaceState(null, '', url);
}

/**
 * happy-dom lays nothing out, so every box is 0 by 0. Gives every element a size, which is what
 * the table needs to work out the rows in view. Returns the function that takes the sizes away again.
 */
export function fakeLayout(width = 1280, height = 720): () => void {
  Object.defineProperty(HTMLElement.prototype, 'clientWidth', { configurable: true, get: () => width });
  Object.defineProperty(HTMLElement.prototype, 'clientHeight', { configurable: true, get: () => height });
  return () => {
    Reflect.deleteProperty(HTMLElement.prototype, 'clientWidth');
    Reflect.deleteProperty(HTMLElement.prototype, 'clientHeight');
  };
}

/** Replaces matchMedia: `matches` answers for a query, and `change()` tells every listener to ask again. */
export function stubMedia(matches: (query: string) => boolean): { change(): void; listeners: Set<() => void> } {
  const listeners = new Set<() => void>();
  vi.stubGlobal('matchMedia', (query: string) => ({
    media: query,
    get matches() {
      return matches(query);
    },
    addEventListener: (_type: string, listener: () => void) => listeners.add(listener),
    removeEventListener: (_type: string, listener: () => void) => listeners.delete(listener),
  }));
  return {
    listeners,
    change() {
      for (const listener of [...listeners]) listener();
    },
  };
}
