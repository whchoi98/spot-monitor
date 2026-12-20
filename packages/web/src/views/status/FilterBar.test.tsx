import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { act } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { REGIONS } from '@spot-monitor/shared';
import { resetBrowser } from '../../testing/dom.js';
import { parseFilters } from './filters.js';

const B = REGIONS[1]!;

interface Setup {
  families?: string[];
  count?: number | null;
  compact?: boolean;
  scoreless?: boolean;
}

async function mount(url = '/', { families = ['c6g', 'm7g', 'm7gd'], count = 12, compact = false, scoreless = false }: Setup = {}) {
  vi.resetModules();
  resetBrowser(url);
  const { useRoute } = await import('../../app/router.js');
  const { FilterBar } = await import('./FilterBar.js');
  function Host() {
    const { query } = useRoute();
    return <FilterBar filters={parseFilters(query)} families={families} count={count} compact={compact} scoreless={scoreless} />;
  }
  return render(<Host />);
}

const filtersNow = () => parseFilters(new URLSearchParams(location.search));
const field = (label: string) => screen.getByLabelText(label) as HTMLInputElement;
const type = (label: string, value: string) => fireEvent.change(field(label), { target: { value } });
/** lets the pause after the last key pass */
const settle = () => act(() => void vi.advanceTimersByTime(250));

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('FilterBar choices', () => {
  it('turns the lowest score off and says why when no type on screen has a score', async () => {
    const { container } = await mount('/', { scoreless: true });
    const score = screen.getByLabelText('최소 점수') as HTMLSelectElement;
    expect(score.disabled).toBe(true);
    const reason = container.querySelector<HTMLElement>('[data-no-scores]');
    expect(reason?.textContent).toBe('이 화면의 타입에는 수집한 점수가 없습니다');
    expect(score.getAttribute('aria-describedby')).toBe(reason?.id);
    expect(reason?.id).toBeTruthy();
  });

  it('leaves a lowest score that is already in the address on, so that it can be taken away', async () => {
    const { container } = await mount('/?score=7', { scoreless: true });
    const score = screen.getByLabelText('최소 점수') as HTMLSelectElement;
    expect(score.disabled).toBe(false);
    expect(container.querySelector('[data-no-scores]')).not.toBeNull();
    fireEvent.change(score, { target: { value: '' } });
    expect(filtersNow().minScore).toBeNull();
    expect((screen.getByLabelText('최소 점수') as HTMLSelectElement).disabled).toBe(true);
  });

  it('gives no reason while the types have scores', async () => {
    const { container } = await mount();
    expect((screen.getByLabelText('최소 점수') as HTMLSelectElement).disabled).toBe(false);
    expect(container.querySelector('[data-no-scores]')).toBeNull();
    expect(screen.getByLabelText('최소 점수').hasAttribute('aria-describedby')).toBe(false);
  });

  it('has no control for the kind of instance or for the region: the tools row above it has them', async () => {
    await mount();
    expect(document.querySelector('input[name="mode"]')).toBeNull();
    expect(document.querySelector('input[name="region"]')).toBeNull();
    expect(screen.queryAllByRole('button')).toEqual([]);
  });

  it('sets the lowest score to show', async () => {
    await mount();
    const push = vi.spyOn(history, 'pushState');
    const score = screen.getByLabelText('최소 점수') as HTMLSelectElement;
    expect([...score.options].map((o) => o.textContent)).toEqual(['전체', ...Array.from({ length: 10 }, (_, i) => `${i + 1} 이상`)]);
    fireEvent.change(score, { target: { value: '7' } });
    expect(filtersNow().minScore).toBe(7);
    expect(push).toHaveBeenCalledTimes(1);
    fireEvent.change(score, { target: { value: '' } });
    expect(location.search).toBe('');
  });
});

describe('FilterBar typed values', () => {
  it('writes a family to the address a moment after the typing stops, without history entries', async () => {
    await mount();
    const push = vi.spyOn(history, 'pushState');
    const replace = vi.spyOn(history, 'replaceState');
    type('계열', 'M7');
    type('계열', 'M7G');
    expect(location.search).toBe('');
    settle();
    expect(filtersNow().family).toBe('m7g');
    expect(replace).toHaveBeenCalledTimes(1);
    expect(push).not.toHaveBeenCalled();
    // the text is the user's: it is not rewritten under the cursor
    expect(field('계열').value).toBe('M7G');
    expect(field('계열').getAttribute('aria-invalid')).toBeNull();
  });

  it('suggests the families of the catalog', async () => {
    const { container } = await mount('/', { families: ['c6g', 'm7g'] });
    const list = container.querySelector('datalist');
    expect(field('계열').getAttribute('list')).toBe(list?.id);
    expect([...(list?.querySelectorAll('option') ?? [])].map((o) => o.value)).toEqual(['c6g', 'm7g']);
  });

  it('marks a value it cannot use and leaves that filter off', async () => {
    await mount('/?family=m7g');
    type('계열', 'm7g!');
    settle();
    expect(location.search).toBe('');
    expect(field('계열').value).toBe('m7g!');
    expect(field('계열').getAttribute('aria-invalid')).toBe('true');
    const note = document.getElementById(field('계열').getAttribute('aria-describedby') ?? '');
    expect(note?.textContent).toBe('쓸 수 없는 값이어서 적용하지 않았습니다');
  });

  it('writes a part of a type name', async () => {
    await mount();
    type('타입 이름', ' M7G.L');
    settle();
    expect(filtersNow().q).toBe('m7g.l');
  });

  it('writes a range when either end is typed', async () => {
    await mount();
    type('vCPU 최소', '2');
    settle();
    expect(filtersNow().vcpu).toEqual([2, null]);
    type('vCPU 최대', '8');
    settle();
    expect(filtersNow().vcpu).toEqual([2, 8]);
    type('메모리(GiB) 최대', '0.5');
    settle();
    expect(filtersNow().memGiB).toEqual([null, 0.5]);
    type('vCPU 최소', '');
    settle();
    expect(filtersNow().vcpu).toEqual([null, 8]);
    expect(filtersNow().memGiB).toEqual([null, 0.5]);
  });

  it('does not apply a range whose ends are the wrong way round', async () => {
    await mount('/?vcpu=2-8');
    expect(field('vCPU 최소').value).toBe('2');
    expect(field('vCPU 최대').value).toBe('8');
    type('vCPU 최소', '16');
    settle();
    expect(filtersNow().vcpu).toEqual([null, null]);
    expect(field('vCPU 최소').getAttribute('aria-invalid')).toBe('true');
    expect(field('vCPU 최대').getAttribute('aria-invalid')).toBe('true');
    expect(document.getElementById(field('vCPU 최대').getAttribute('aria-describedby') ?? '')?.textContent).toBe('쓸 수 없는 값이어서 적용하지 않았습니다');
    type('vCPU 최대', '32');
    settle();
    expect(filtersNow().vcpu).toEqual([16, 32]);
    expect(field('vCPU 최소').getAttribute('aria-invalid')).toBeNull();
  });

  it('does not let a late typed value undo a choice made in the meantime', async () => {
    await mount();
    const { setQuery } = await import('../../app/router.js');
    type('계열', 'm7g');
    // the tools row above the bar writes to the same address
    act(() => setQuery({ mode: 'gpu' }));
    settle();
    expect(filtersNow()).toMatchObject({ mode: 'gpu', family: 'm7g' });
  });

  it('shows the value of the address after a step back', async () => {
    await mount('/?family=m7g&vcpu=2-8');
    expect(field('계열').value).toBe('m7g');
    act(() => {
      history.replaceState(null, '', '/?family=c6g');
      window.dispatchEvent(new PopStateEvent('popstate'));
    });
    expect(field('계열').value).toBe('c6g');
    expect(field('vCPU 최소').value).toBe('');
    expect(field('vCPU 최대').value).toBe('');
  });
});

describe('FilterBar on a narrow screen', () => {
  it('keeps the typed filters folded away until one is set', async () => {
    const { container } = await mount('/', { compact: true });
    const more = container.querySelector('details');
    expect(more?.open).toBe(false);
    expect(more?.querySelector('summary')?.textContent).toBe('상세 조건');
    for (const label of ['계열', 'vCPU 최소', '메모리(GiB) 최대', '최소 점수', '타입 이름']) expect(more?.contains(field(label)), label).toBe(true);
    expect(more?.contains(screen.getByRole('status'))).toBe(false);
  });

  it('opens them when the address sets one', async () => {
    const { container } = await mount('/?score=7', { compact: true });
    expect(container.querySelector('details')?.open).toBe(true);
  });

  it('shows them all in one bar on a wide screen', async () => {
    const { container } = await mount('/');
    expect(container.querySelector('details')).toBeNull();
  });
});

describe('FilterBar reset and count', () => {
  it('offers a reset only when a filter is set, and keeps what the tools row chose, the sort and the open type', async () => {
    await mount();
    expect(screen.queryByRole('button', { name: '필터 초기화' })).toBeNull();
    cleanup();
    await mount(`/?mode=gpu&region=${B.short}&chg=7d&watch=1&family=g6&vcpu=4-&mem=-64&score=7&q=xl&sort=${B.short}.spot&dir=desc&open=g6.xlarge`);
    fireEvent.click(screen.getByRole('button', { name: '필터 초기화' }));
    expect(location.search).toBe(`?mode=gpu&region=${B.short}&chg=7d&watch=1&sort=${B.short}.spot&dir=desc&open=g6.xlarge`);
    expect(field('계열').value).toBe('');
    expect(field('vCPU 최소').value).toBe('');
    expect(field('메모리(GiB) 최대').value).toBe('');
    expect(field('타입 이름').value).toBe('');
    expect(screen.queryByRole('button', { name: '필터 초기화' })).toBeNull();
  });

  it('tells how many types the filters leave', async () => {
    await mount('/', { count: 1383 });
    expect(screen.getByRole('status').textContent).toBe('타입 1,383개');
    cleanup();
    await mount('/', { count: null });
    expect(screen.getByRole('status').textContent).toBe('');
  });
});
