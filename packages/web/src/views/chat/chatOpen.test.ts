import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const KEY = 'sm.chat.open';
const load = async () => {
  vi.resetModules();
  return import('./chatOpen.js');
};

beforeEach(() => {
  sessionStorage.clear();
});
afterEach(() => {
  vi.unstubAllGlobals();
});

describe('chatOpen', () => {
  it('is closed in a new tab and open where the tab stored it', async () => {
    expect((await load()).isChatOpen()).toBe(false);
    sessionStorage.setItem(KEY, '1');
    expect((await load()).isChatOpen()).toBe(true);
    sessionStorage.setItem(KEY, 'true');
    expect((await load()).isChatOpen()).toBe(false);
  });
  it('stores the change and tells every reader once', async () => {
    const { isChatOpen, setChatOpen, subscribeChatOpen } = await load();
    const told = vi.fn();
    const leave = subscribeChatOpen(told);
    setChatOpen(true);
    expect(isChatOpen()).toBe(true);
    expect(sessionStorage.getItem(KEY)).toBe('1');
    expect(told).toHaveBeenCalledTimes(1);
    setChatOpen(true);
    expect(told).toHaveBeenCalledTimes(1);
    setChatOpen(false);
    expect(isChatOpen()).toBe(false);
    expect(sessionStorage.getItem(KEY)).toBeNull();
    expect(told).toHaveBeenCalledTimes(2);
    leave();
    setChatOpen(true);
    expect(told).toHaveBeenCalledTimes(2);
  });
  it('works without a storage: closed at first, and a change holds until the page is left', async () => {
    const broken = () => {
      throw new Error('no storage');
    };
    vi.stubGlobal('sessionStorage', { getItem: broken, setItem: broken, removeItem: broken });
    const { isChatOpen, setChatOpen } = await load();
    expect(isChatOpen()).toBe(false);
    expect(() => setChatOpen(true)).not.toThrow();
    expect(isChatOpen()).toBe(true);
  });
});
