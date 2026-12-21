'use client';

import { useCallback, useEffect, useRef } from 'react';

/** Runs `fn` at once, then at most once per `gapMs`. A call inside the gap
 *  isn't lost: it runs when the gap is up, so the last change always lands. */
export function useThrottled(fn: () => void, gapMs: number): () => void {
  const latest = useRef(fn);
  const lastRun = useRef(0);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    latest.current = fn;
  }, [fn]);
  useEffect(
    () => () => {
      if (timer.current) clearTimeout(timer.current);
      timer.current = null;
    },
    [],
  );

  return useCallback(() => {
    if (timer.current) return;
    const run = () => {
      timer.current = null;
      lastRun.current = Date.now();
      latest.current();
    };
    const wait = lastRun.current + gapMs - Date.now();
    if (wait <= 0) run();
    else timer.current = setTimeout(run, wait);
  }, [gapMs]);
}
