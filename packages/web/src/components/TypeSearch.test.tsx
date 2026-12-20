import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CATALOG, resetBrowser, stubApi } from '../testing/dom.js';

let asked: string[] = [];

async function mount(url = '/', answers: Parameters<typeof stubApi>[0] = { '/api/catalog/instances': CATALOG }) {
  vi.resetModules();
  resetBrowser(url);
  asked = stubApi(answers);
  const { TypeSearch } = await import('./TypeSearch.js');
  render(<TypeSearch />);
  return screen.getByRole('combobox', { name: '인스턴스 타입 검색' }) as HTMLInputElement;
}

function type(input: HTMLInputElement, text: string): void {
  fireEvent.focus(input);
  fireEvent.change(input, { target: { value: text } });
}

const optionNames = () => screen.queryAllByRole('option').map((o) => o.querySelector('[data-part="type"]')?.textContent);

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('TypeSearch', () => {
  it('takes the focus on Ctrl+K and on Cmd+K', async () => {
    const input = await mount();
    fireEvent.keyDown(window, { key: 'k', ctrlKey: true });
    expect(document.activeElement).toBe(input);
    input.blur();
    fireEvent.keyDown(window, { key: 'K', metaKey: true });
    expect(document.activeElement).toBe(input);
    input.blur();
    fireEvent.keyDown(window, { key: 'k' });
    expect(document.activeElement).not.toBe(input);
  });
  it('asks for the catalog only once the search is used', async () => {
    const input = await mount();
    expect(asked).toEqual([]);
    fireEvent.focus(input);
    await waitFor(() => expect(asked).toEqual(['/api/catalog/instances']));
  });
  it('lists the matching types with their size while typing', async () => {
    const input = await mount();
    type(input, 'g6e');
    await waitFor(() => expect(optionNames()).toEqual(['g6e.xlarge', 'g6e.4xlarge']));
    expect(input.getAttribute('aria-expanded')).toBe('true');
    expect(screen.getAllByRole('option')[1]?.textContent).toContain('16 vCPU');
    expect(screen.getAllByRole('option')[1]?.textContent).toContain('128 GiB');
    expect(screen.getAllByRole('option')[1]?.textContent).toContain('L40S x1');
    expect(screen.getByRole('status').textContent).toBe('찾은 타입 2개');
  });
  it('opens the type chosen with the arrow keys and Enter, and keeps the filters of the status screen', async () => {
    const input = await mount('/?region=icn');
    type(input, 'g6e');
    await waitFor(() => expect(optionNames()).toHaveLength(2));
    expect(input.getAttribute('aria-activedescendant')).toBe(screen.getAllByRole('option')[0]?.id);
    fireEvent.keyDown(input, { key: 'ArrowDown' });
    expect(screen.getAllByRole('option')[1]?.getAttribute('aria-selected')).toBe('true');
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(location.pathname).toBe('/');
    expect(new URLSearchParams(location.search).get('open')).toBe('g6e.4xlarge');
    expect(new URLSearchParams(location.search).get('region')).toBe('icn');
    expect(input.value).toBe('');
    expect(screen.queryAllByRole('option')).toHaveLength(0);
  });
  it('wraps around at both ends of the list', async () => {
    const input = await mount();
    type(input, 'g6e');
    await waitFor(() => expect(optionNames()).toHaveLength(2));
    fireEvent.keyDown(input, { key: 'ArrowUp' });
    expect(screen.getAllByRole('option')[1]?.getAttribute('aria-selected')).toBe('true');
    fireEvent.keyDown(input, { key: 'ArrowDown' });
    expect(screen.getAllByRole('option')[0]?.getAttribute('aria-selected')).toBe('true');
  });
  it('goes to the status screen from another screen', async () => {
    const input = await mount('/collect?x=1');
    type(input, 'm7g');
    await waitFor(() => expect(optionNames()).toEqual(['m7g.large']));
    fireEvent.click(screen.getAllByRole('option')[0]!);
    expect(location.pathname + location.search).toBe('/?open=m7g.large');
  });
  it('clears and closes on Escape', async () => {
    const input = await mount();
    type(input, 'g6e');
    await waitFor(() => expect(optionNames()).toHaveLength(2));
    fireEvent.keyDown(input, { key: 'Escape' });
    expect(input.value).toBe('');
    expect(input.getAttribute('aria-expanded')).toBe('false');
    expect(location.search).toBe('');
  });
  it('says when no type matches', async () => {
    const input = await mount();
    type(input, 'zzz');
    await waitFor(() => expect(screen.getByRole('status').textContent).toBe('일치하는 타입이 없습니다'));
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(location.search).toBe('');
  });
  it('says when the list of types could not be loaded', async () => {
    const input = await mount('/', { '/api/catalog/instances': () => new Response('{"error":"catalog-not-ready"}', { status: 503 }) });
    type(input, 'g6e');
    await waitFor(() => expect(screen.getByRole('status').textContent).toBe('타입 목록을 불러오지 못했습니다'));
  });
});
