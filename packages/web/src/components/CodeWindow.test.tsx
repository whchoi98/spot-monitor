import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { act } from 'react';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { resetBrowser } from '../testing/dom.js';

const CODE = 'requirements:\n  - key: karpenter.sh/capacity-type';

function stubClipboard(writeText: ((text: string) => Promise<void>) | undefined): void {
  Object.defineProperty(window.navigator, 'clipboard', { value: writeText ? { writeText } : undefined, configurable: true });
}

beforeAll(() => void vi.useFakeTimers());
afterAll(() => void vi.useRealTimers());
afterEach(() => {
  cleanup();
  stubClipboard(undefined);
});

/** The window in a Korean browser. The language is read when the modules load, so they load after the browser is set. */
async function mount(code = CODE, title = 'Karpenter', name = 'karpenter') {
  vi.resetModules();
  resetBrowser();
  const { CodeWindow } = await import('./CodeWindow.js');
  const view = render(<CodeWindow title={title} code={code} name={name} />);
  return { ...view, show: (next: string) => view.rerender(<CodeWindow title={title} code={next} name={name} />) };
}

async function press(button: HTMLElement): Promise<void> {
  fireEvent.click(button);
  // the answer of the clipboard
  await act(async () => {
    await vi.advanceTimersByTimeAsync(0);
  });
}

describe('CodeWindow', () => {
  it('shows the code as it is, under a bar with its name and a copy button', async () => {
    const { container } = await mount();
    expect(container.querySelector('pre code')?.textContent).toBe(CODE);
    expect(container.querySelector('[data-code-title]')?.textContent).toBe('Karpenter');
    const button = container.querySelector<HTMLElement>('button[data-copy="karpenter"]');
    expect(button?.textContent).toBe('복사');
    // a code line longer than the window scrolls sideways, which the keyboard can only do in a box that takes the focus
    expect(container.querySelector('pre')?.getAttribute('tabindex')).toBe('0');
    expect(screen.getByRole('group', { name: 'Karpenter' })).toBeTruthy();
  });
  it('copies the code and says so for two seconds', async () => {
    const writeText = vi.fn(async () => {});
    stubClipboard(writeText);
    await mount();
    const button = screen.getByRole('button');
    await press(button);
    expect(writeText).toHaveBeenCalledWith(CODE);
    expect(button.textContent).toBe('복사됨');
    expect(screen.getByRole('status').textContent).toBe('복사됨');
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2000);
    });
    expect(button.textContent).toBe('복사');
    expect(screen.getByRole('status').textContent).toBe('');
  });
  it('says so when the browser refuses to copy', async () => {
    stubClipboard(async () => {
      throw new Error('denied');
    });
    await mount();
    await press(screen.getByRole('button'));
    expect(screen.getByRole('button').textContent).toBe('복사');
    expect(screen.getByRole('status').textContent).toBe('복사하지 못했습니다');
  });
  it('says so in a browser without a clipboard', async () => {
    stubClipboard(undefined);
    await mount();
    await press(screen.getByRole('button'));
    expect(screen.getByRole('status').textContent).toBe('복사하지 못했습니다');
  });
  it('copies the code on screen after the code has changed', async () => {
    const writeText = vi.fn(async () => {});
    stubClipboard(writeText);
    const view = await mount('a.large', 'Types', 'types');
    view.show('a.large,b.large');
    await press(screen.getByRole('button'));
    expect(writeText).toHaveBeenCalledWith('a.large,b.large');
  });
});
