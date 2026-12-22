import { cleanup, render } from '@testing-library/react';
import { useRef } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { stubMedia } from '../../testing/dom.js';
import { spanLeft, useSideScroll } from './sideScroll.js';

afterEach(cleanup);

describe('spanLeft', () => {
  // a drawing 1,000 wide behind a window of 300
  it('puts what fits into the middle of the window', () => {
    expect(spanLeft({ from: 500, to: 600, first: 500 }, 1000, 300)).toBe(400);
  });
  it('starts at the first part when all of it does not fit', () => {
    expect(spanLeft({ from: 100, to: 900, first: 700 }, 1000, 300)).toBe(692);
    expect(spanLeft({ from: 100, to: 900, first: 100 }, 1000, 300)).toBe(92);
  });
  it('stays inside the drawing', () => {
    expect(spanLeft({ from: 0, to: 100, first: 0 }, 1000, 300)).toBe(0);
    expect(spanLeft({ from: 900, to: 1000, first: 900 }, 1000, 300)).toBe(700);
    expect(spanLeft({ from: 0, to: 100, first: 0 }, 200, 300)).toBe(0);
  });
});

function Box({ span, motion = 'on' }: { span: { from: number; to: number; first: number } | null; motion?: 'on' | 'off' }) {
  const box = useRef<HTMLDivElement>(null);
  useSideScroll(box, span, 1000);
  return (
    <div data-motion={motion}>
      <div ref={box}>
        <svg />
      </div>
    </div>
  );
}

describe('useSideScroll', () => {
  const setup = (drawing: number, window: number) => {
    const scrollTo = vi.fn();
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockReturnValue({ width: drawing } as DOMRect);
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(window);
    HTMLElement.prototype.scrollTo = scrollTo as unknown as typeof HTMLElement.prototype.scrollTo;
    return scrollTo;
  };
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });
  it('brings a chosen part into the window, in the size the drawing has on screen', () => {
    const scrollTo = setup(500, 200);
    const view = render(<Box span={null} />);
    expect(scrollTo).not.toHaveBeenCalled();
    view.rerender(<Box span={{ from: 500, to: 600, first: 500 }} />);
    expect(scrollTo).toHaveBeenCalledWith({ left: 175, behavior: 'smooth' });
  });
  it('jumps there without a movement when the motion of the screen is off', () => {
    const scrollTo = setup(500, 200);
    render(<Box span={{ from: 500, to: 600, first: 500 }} motion="off" />);
    expect(scrollTo).toHaveBeenCalledWith({ left: 175, behavior: 'auto' });
  });
  it('jumps there for a visitor who asked the system for less motion', () => {
    stubMedia((query) => query === '(prefers-reduced-motion: reduce)');
    const scrollTo = setup(500, 200);
    render(<Box span={{ from: 500, to: 600, first: 500 }} />);
    expect(scrollTo).toHaveBeenCalledWith({ left: 175, behavior: 'auto' });
  });
  it('does not scroll again when only the motion is turned off', () => {
    const scrollTo = setup(500, 200);
    const span = { from: 500, to: 600, first: 500 };
    const view = render(<Box span={span} />);
    view.rerender(<Box span={span} motion="off" />);
    expect(scrollTo).toHaveBeenCalledTimes(1);
  });
  it('leaves a drawing that fits where it is', () => {
    const scrollTo = setup(500, 500);
    render(<Box span={{ from: 500, to: 600, first: 500 }} />);
    expect(scrollTo).not.toHaveBeenCalled();
  });
});
