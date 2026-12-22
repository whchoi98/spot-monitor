import { useEffect, type RefObject } from 'react';

/** The part of a drawing a step is about, in the units of the drawing: from its left to its right end, and where its first piece starts. */
export interface Span {
  from: number;
  to: number;
  first: number;
}

/** Air left of the first piece when the part starts the window. */
const LEAD = 8;

/** How far to scroll: the part in the middle of the window when it fits, else its first piece at the left. */
export function spanLeft(span: Span, drawingWidth: number, windowWidth: number): number {
  const left = span.to - span.from <= windowWidth ? (span.from + span.to - windowWidth) / 2 : span.first - LEAD;
  return Math.min(Math.max(0, left), Math.max(0, drawingWidth - windowWidth));
}

/** Whether the visitor wants no movement: by the button of the screen, or by a setting of the system. */
function isStill(el: Element): boolean {
  return el.closest('[data-motion="off"]') != null || window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

/**
 * Scrolls a box sideways to the part of its drawing (its first child) that a step is about, where
 * the drawing is wider than the box. `units` is the width of the drawing in its own units.
 */
export function useSideScroll(box: RefObject<HTMLElement | null>, span: Span | null, units: number): void {
  const { from, to, first } = span ?? { from: null, to: null, first: null };
  useEffect(() => {
    const el = box.current;
    const width = el?.firstElementChild?.getBoundingClientRect().width ?? 0;
    if (from == null || !el || width <= el.clientWidth) return;
    const scale = width / units;
    el.scrollTo({ left: spanLeft({ from: from * scale, to: to * scale, first: first * scale }, width, el.clientWidth), behavior: isStill(el) ? 'auto' : 'smooth' });
  }, [box, from, to, first, units]);
}
