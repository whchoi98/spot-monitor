import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { REGIONS } from '@spot-monitor/shared';
import { resetBrowser } from '../../testing/dom.js';
import { parseFilters } from './filters.js';

const A = REGIONS[0]!;
const B = REGIONS[1]!;

async function mount(url = '/', compact = false, lang?: 'en') {
  vi.resetModules();
  resetBrowser(url);
  if (lang) localStorage.setItem('sm.lang', lang);
  const { useRoute } = await import('../../app/router.js');
  const { ToolsRow } = await import('./ToolsRow.js');
  function Host() {
    const { query } = useRoute();
    return <ToolsRow filters={parseFilters(query)} compact={compact} />;
  }
  return render(<Host />);
}

const filtersNow = () => parseFilters(new URLSearchParams(location.search));
const radio = (name: string, value: string) => {
  const found = document.querySelector<HTMLInputElement>(`input[name="${name}"][value="${value}"]`);
  if (!found) throw new Error(`no option ${value} of ${name}`);
  return found;
};
const values = (name: string) => [...document.querySelectorAll<HTMLInputElement>(`input[name="${name}"]`)].map((input) => input.value);
const watchButton = () => document.querySelector<HTMLButtonElement>('button[data-watch]')!;

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('ToolsRow region', () => {
  it('offers all regions first and then the four regions, with the first region chosen', async () => {
    await mount();
    expect(values('region')).toEqual(['all', ...REGIONS.map((r) => r.short)]);
    expect(radio('region', A.short).checked).toBe(true);
    expect(screen.getByRole('radiogroup', { name: '리전' })).toBeTruthy();
    expect(screen.getByRole('radio', { name: `${A.short.toUpperCase()} ${A.ko}` })).toBe(radio('region', A.short));
    // read aloud as "all regions", drawn as the one word
    const all = screen.getByRole('radio', { name: '전체 리전' });
    expect(all).toBe(radio('region', 'all'));
    expect(all.closest('label')?.querySelector('[aria-hidden="true"]')?.textContent).toBe('전체');
    expect(all.closest('label')?.getAttribute('title')).toBe('전체 리전');
  });

  it('names the choice of all regions in English', async () => {
    await mount('/', false, 'en');
    expect(screen.getByRole('radio', { name: 'All regions' })).toBe(radio('region', 'all'));
    expect(radio('region', 'all').closest('label')?.querySelector('[aria-hidden="true"]')?.textContent).toBe('All');
  });

  it('chooses a region with a history entry and leaves the address empty for the first one', async () => {
    await mount();
    const push = vi.spyOn(history, 'pushState');
    fireEvent.click(radio('region', B.short));
    expect(location.search).toBe(`?region=${B.short}`);
    expect(radio('region', B.short).checked).toBe(true);
    expect(push).toHaveBeenCalledTimes(1);
    fireEvent.click(radio('region', A.short));
    expect(location.search).toBe('');
  });

  it('chooses the comparison of all regions', async () => {
    await mount();
    fireEvent.click(radio('region', 'all'));
    expect(location.search).toBe('?region=all');
    expect(radio('region', 'all').checked).toBe(true);
  });

  it('has no choice of all regions on a narrow screen and shows the first region as chosen when the address asks for it', async () => {
    await mount('/?region=all', true);
    expect(values('region')).toEqual(REGIONS.map((r) => r.short));
    expect(radio('region', A.short).checked).toBe(true);
  });

  it('takes a sort by a column of one region along to the region chosen', async () => {
    await mount(`/?sort=${A.short}.spot&dir=desc`);
    fireEvent.click(radio('region', B.short));
    expect(filtersNow()).toMatchObject({ region: B.short, sort: `${B.short}.spot`, dir: 'desc' });
    fireEvent.click(radio('region', A.short));
    expect(location.search).toBe(`?sort=${A.short}.spot&dir=desc`);
  });

  it('keeps a sort the comparison has a column for and drops one it has none for', async () => {
    await mount(`/?sort=${A.short}.change&dir=desc`);
    fireEvent.click(radio('region', 'all'));
    expect(filtersNow()).toMatchObject({ region: 'all', sort: `${A.short}.change`, dir: 'desc' });
    cleanup();
    await mount(`/?sort=${A.short}.savings&dir=desc`);
    fireEvent.click(radio('region', 'all'));
    expect(filtersNow()).toMatchObject({ region: 'all', sort: 'type', dir: 'asc' });
    cleanup();
    await mount(`/?region=all&sort=${B.short}.score&dir=desc`);
    fireEvent.click(radio('region', A.short));
    expect(filtersNow()).toMatchObject({ region: A.short, sort: `${A.short}.score`, dir: 'desc' });
  });

  it('leaves a sort by a column of the specification as it is', async () => {
    await mount('/?sort=vcpu&dir=desc');
    fireEvent.click(radio('region', B.short));
    expect(filtersNow()).toMatchObject({ region: B.short, sort: 'vcpu', dir: 'desc' });
  });
});

describe('ToolsRow kind, period and watchlist', () => {
  it('switches between general and GPU instances and adds a history entry', async () => {
    await mount();
    const push = vi.spyOn(history, 'pushState');
    expect((screen.getByRole('radio', { name: '일반' }) as HTMLInputElement).checked).toBe(true);
    fireEvent.click(screen.getByRole('radio', { name: 'GPU' }));
    expect(filtersNow().mode).toBe('gpu');
    expect(push).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('radio', { name: '일반' }));
    expect(location.search).toBe('');
  });

  it('drops a sort by the GPU column when the kind without that column is chosen', async () => {
    await mount('/?mode=gpu&sort=gpu&dir=desc');
    fireEvent.click(screen.getByRole('radio', { name: '일반' }));
    expect(location.search).toBe('');
    cleanup();
    await mount('/?mode=gpu&sort=vcpu&dir=desc');
    fireEvent.click(screen.getByRole('radio', { name: '일반' }));
    expect(filtersNow()).toMatchObject({ mode: 'general', sort: 'vcpu', dir: 'desc' });
  });

  it('chooses what a change is measured against: 24 hours or 7 days', async () => {
    await mount();
    expect(screen.getByRole('radiogroup', { name: '변동 기준' })).toBeTruthy();
    expect(screen.getByRole('radio', { name: '24시간' })).toBe(radio('chg', '1d'));
    expect(radio('chg', '1d').checked).toBe(true);
    fireEvent.click(screen.getByRole('radio', { name: '7일' }));
    expect(location.search).toBe('?chg=7d');
    expect(radio('chg', '7d').checked).toBe(true);
    fireEvent.click(radio('chg', '1d'));
    expect(location.search).toBe('');
  });

  it('turns the list down to the watched types and back', async () => {
    await mount();
    expect(watchButton().getAttribute('aria-pressed')).toBe('false');
    expect(watchButton().textContent).toBe('관심만');
    fireEvent.click(watchButton());
    expect(location.search).toBe('?watch=1');
    expect(watchButton().getAttribute('aria-pressed')).toBe('true');
    fireEvent.click(watchButton());
    expect(location.search).toBe('');
  });

  it('keeps every other value of the address when one of its own changes', async () => {
    await mount('/?family=m7g&open=m7g.large');
    fireEvent.click(radio('region', B.short));
    fireEvent.click(radio('chg', '7d'));
    fireEvent.click(watchButton());
    expect(location.search).toBe(`?family=m7g&open=m7g.large&region=${B.short}&chg=7d&watch=1`);
  });

  it('reads in English', async () => {
    await mount('/', false, 'en');
    expect(screen.getByRole('group', { name: 'View' })).toBeTruthy();
    expect(screen.getByRole('radio', { name: `${A.short.toUpperCase()} ${A.en}` })).toBeTruthy();
    expect(screen.getByRole('radio', { name: 'All regions' })).toBeTruthy();
    expect(screen.getByRole('radiogroup', { name: 'Change over' })).toBeTruthy();
    expect(screen.getByRole('radio', { name: '24 hours' })).toBeTruthy();
    expect(screen.getByRole('radio', { name: '7 days' })).toBeTruthy();
    expect(watchButton().textContent).toBe('Watchlist only');
  });
});
