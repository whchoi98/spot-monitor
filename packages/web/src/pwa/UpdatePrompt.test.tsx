import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { act } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { resetBrowser } from '../testing/dom.js';

type Options = { onNeedRefresh?: () => void };
const sw = vi.hoisted(() => ({ calls: [] as Options[], update: vi.fn(async (_reload?: boolean) => {}) }));
vi.mock('virtual:pwa-register', () => ({
  registerSW(options: Options) {
    sw.calls.push(options);
    return sw.update;
  },
}));

async function mount(lang: 'ko' | 'en' = 'ko') {
  vi.resetModules();
  resetBrowser('/');
  localStorage.setItem('sm.lang', lang);
  sw.calls.length = 0;
  sw.update.mockClear();
  Object.defineProperty(window.navigator, 'serviceWorker', { value: new EventTarget(), configurable: true });
  const [{ UpdatePrompt }, pwa] = await Promise.all([import('./UpdatePrompt.js'), import('./register.js')]);
  pwa.registerPwa();
  const view = render(<UpdatePrompt />);
  const newVersion = () => act(() => sw.calls[0]?.onNeedRefresh?.());
  return { ...view, newVersion };
}

afterEach(() => {
  cleanup();
  Reflect.deleteProperty(window.navigator, 'serviceWorker');
});

describe('UpdatePrompt', () => {
  it('shows nothing until a new version is waiting', async () => {
    const { container } = await mount();
    expect(container.textContent).toBe('');
  });
  it('says that a new version is there and reloads into it on request', async () => {
    const { newVersion } = await mount();
    newVersion();
    expect(screen.getByRole('status').textContent).toContain('새 버전이 있습니다');
    fireEvent.click(screen.getByRole('button', { name: '새로 고침' }));
    expect(sw.update).toHaveBeenCalledWith(true);
  });
  it('goes away when dismissed and does not come back', async () => {
    const { container, newVersion } = await mount();
    newVersion();
    fireEvent.click(screen.getByRole('button', { name: '안내 닫기' }));
    expect(container.textContent).toBe('');
    newVersion();
    expect(container.textContent).toBe('');
    expect(sw.update).not.toHaveBeenCalled();
  });
  it('reads in English', async () => {
    const { newVersion } = await mount('en');
    newVersion();
    expect(screen.getByRole('status').textContent).toContain('A new version is available');
    expect(screen.getByRole('button', { name: 'Reload' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Dismiss' })).toBeTruthy();
  });
});
