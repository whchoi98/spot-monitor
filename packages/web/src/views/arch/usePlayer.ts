import { useCallback, useEffect, useMemo, useState } from 'react';

/** How long a step stays while the steps play: long enough to read its text. */
export const DWELL_MS = 6000;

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

/** Steps that can be chosen, or played one after another up to the last. */
export function usePlayer(count: number, dwellMs: number = DWELL_MS): Player {
  const [state, setState] = useState<{ step: number | null; playing: boolean }>(IDLE);
  const { step, playing } = state;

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
