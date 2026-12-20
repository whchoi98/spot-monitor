import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { resetBrowser } from '../testing/dom.js';

async function load() {
  vi.resetModules();
  resetBrowser();
  return (await import('./StarButton.js')).StarButton;
}
afterEach(cleanup);

describe('StarButton', () => {
  it('adds a type to the watchlist and takes it away, and says which of the two it will do', async () => {
    const StarButton = await load();
    render(<StarButton type="m7g.large" />);
    const button = screen.getByRole('button', { name: 'm7g.large 관심 타입에 추가' });
    expect(button.getAttribute('aria-pressed')).toBe('false');
    fireEvent.click(button);
    expect(screen.getByRole('button', { name: 'm7g.large 관심 타입에서 삭제' }).getAttribute('aria-pressed')).toBe('true');
    expect(JSON.parse(localStorage.getItem('sm.watch')!)).toEqual(['m7g.large']);
    fireEvent.click(button);
    expect(button.getAttribute('aria-pressed')).toBe('false');
  });
  it('does not pass its click on to the row it sits in', async () => {
    const StarButton = await load();
    const onRow = vi.fn();
    render(
      <div onClick={onRow}>
        <StarButton type="m7g.large" />
      </div>,
    );
    fireEvent.click(screen.getByRole('button'));
    expect(onRow).not.toHaveBeenCalled();
  });
});
