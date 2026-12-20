import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';
import { useRoute } from './router.js';

beforeEach(() => {
  history.replaceState(null, '', '/?region=icn&gpu=1');
});

describe('useRoute', () => {
  it('reads the path and the query of the address', () => {
    const { result } = renderHook(useRoute);
    expect(result.current.path).toBe('/');
    expect(result.current.query.get('region')).toBe('icn');
  });
  it('changes one query value and keeps the others', () => {
    const { result } = renderHook(useRoute);
    act(() => result.current.setQuery({ sort: 'iad.spot' }));
    expect(new URLSearchParams(location.search).get('sort')).toBe('iad.spot');
    expect(result.current.query.get('sort')).toBe('iad.spot');
    expect(result.current.query.get('region')).toBe('icn');
    expect(result.current.query.get('gpu')).toBe('1');
  });
  it('removes a query value set to null and leaves no bare question mark', () => {
    const { result } = renderHook(useRoute);
    act(() => result.current.setQuery({ region: null, gpu: null }));
    expect(location.search).toBe('');
    expect(location.pathname).toBe('/');
  });
  it('restores the previous query when the browser goes back', async () => {
    const { result } = renderHook(useRoute);
    act(() => result.current.setQuery({ sort: 'iad.spot' }));
    // what the browser does on Back: the address is the previous entry again and popstate fires
    await act(async () => {
      history.replaceState(null, '', '/?region=icn&gpu=1');
      window.dispatchEvent(new PopStateEvent('popstate'));
    });
    expect(result.current.query.get('sort')).toBeNull();
    expect(result.current.query.get('region')).toBe('icn');
  });
  it('adds a history entry by default and replaces the current one on request', () => {
    const { result } = renderHook(useRoute);
    const before = history.length;
    act(() => result.current.setQuery({ sort: 'a' }));
    expect(history.length).toBe(before + 1);
    act(() => result.current.setQuery({ sort: 'b' }, { replace: true }));
    expect(history.length).toBe(before + 1);
  });
  it('moves to another path and tells every component', () => {
    const a = renderHook(useRoute);
    const b = renderHook(useRoute);
    act(() => a.result.current.navigate('/collect'));
    expect(b.result.current.path).toBe('/collect');
    expect(b.result.current.query.toString()).toBe('');
  });
});
