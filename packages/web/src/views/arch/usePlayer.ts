import { useCallback, useEffect, useMemo, useState } from 'react';

/** The shortest time a step stays while the steps play. */
export const DWELL_MS = 6000;
/** For a word, at a calm 200 words a minute. */
const WORD_MS = 300;
/** For finding the text again after the drawing has changed. */
const TURN_MS = 1000;

/** How long a step stays while the steps play: long enough to read its text. */
export function readingMs(text: string): number {
  return Math.max(DWELL_MS, text.trim().split(/\s+/).length * WORD_MS + TURN_MS);
}

export interface Player {
  /** null: no step is chosen and the whole is shown */
  step: number | null;
  playing: boolean;
  /** Chooses a step and stops playing. The chosen step again lets go of it, unless it was playing: then it means "stop here". */
  pick(step: number): void;
  clear(): void;
  /** Plays on from the chosen step, from the first without one or after the last; or pauses. */
  toggle(): void;
}

const IDLE = { step: null, playing: false } as const;

/** Steps that can be chosen, or played one after another up to the last. `dwell` is the time of every step, or of each. */
export function usePlayer(count: number, dwell: number | readonly number[] = DWELL_MS): Player {
  const [state, setState] = useState<{ step: number | null; playing: boolean }>(IDLE);
  const { step, playing } = state;
  const dwellMs = typeof dwell === 'number' ? dwell : (dwell[step ?? 0] ?? DWELL_MS);

  useEffect(() => {
    if (!playing) return undefined;
    const timer = setTimeout(() => {
      setState((s) => (s.step != null && s.step < count - 1 ? { step: s.step + 1, playing: true } : { ...s, playing: false }));
    }, dwellMs);
    return () => clearTimeout(timer);
  }, [playing, step, count, dwellMs]);

  const pick = useCallback((next: number) => setState((s) => (s.step === next && !s.playing ? IDLE : { step: next, playing: false })), []);
  const clear = useCallback(() => setState(IDLE), []);
  const toggle = useCallback(
    () => setState((s) => (s.playing ? { ...s, playing: false } : { step: s.step == null || s.step >= count - 1 ? 0 : s.step, playing: true })),
    [count],
  );
  return useMemo(() => ({ step, playing, pick, clear, toggle }), [step, playing, pick, clear, toggle]);
}
