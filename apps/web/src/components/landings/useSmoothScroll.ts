import Lenis from 'lenis';
import { useEffect, useState } from 'react';

function readReducedMotion(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false;
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

/**
 * Tracks the visitor's `prefers-reduced-motion: reduce` setting live, including runtime toggles.
 */
export function useReducedMotion(): boolean {
  const [reduced, setReduced] = useState<boolean>(() => readReducedMotion());

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
    const query = window.matchMedia('(prefers-reduced-motion: reduce)');
    const apply = () => setReduced(query.matches);
    apply();
    if (typeof query.addEventListener === 'function') {
      query.addEventListener('change', apply);
      return () => query.removeEventListener('change', apply);
    }
    return undefined;
  }, []);

  return reduced;
}

/**
 * Enables damped Lenis smooth scrolling on full-page public landings when `enabled` is true
 * and `prefers-reduced-motion: reduce` is inactive. Safe in SSR and jsdom.
 */
export function useSmoothScroll(enabled: boolean): void {
  const reducedMotion = useReducedMotion();

  useEffect(() => {
    if (!enabled || reducedMotion) return;
    if (
      typeof window === 'undefined' ||
      typeof document === 'undefined' ||
      typeof requestAnimationFrame !== 'function' ||
      typeof cancelAnimationFrame !== 'function' ||
      typeof ResizeObserver === 'undefined' ||
      typeof window.matchMedia !== 'function'
    ) {
      return;
    }

    let active: Lenis;
    try {
      active = new Lenis({
        lerp: 0.085,
        duration: 1.15,
        smoothWheel: true,
        touchMultiplier: 1.4,
      });
    } catch {
      return;
    }
    let rafId: number | null = null;
    let disposed = false;

    const tick = (time: number) => {
      if (disposed || document.hidden) {
        rafId = null;
        return;
      }
      active.raf(time);
      rafId = requestAnimationFrame(tick);
    };

    const start = () => {
      if (!disposed && !document.hidden && rafId === null) {
        rafId = requestAnimationFrame(tick);
      }
    };

    const onVisibilityChange = () => {
      if (document.hidden) {
        if (rafId !== null) {
          cancelAnimationFrame(rafId);
          rafId = null;
        }
      } else {
        start();
      }
    };

    document.addEventListener('visibilitychange', onVisibilityChange);
    start();

    return () => {
      disposed = true;
      document.removeEventListener('visibilitychange', onVisibilityChange);
      if (rafId !== null) {
        cancelAnimationFrame(rafId);
        rafId = null;
      }
      active.destroy();
    };
  }, [enabled, reducedMotion]);
}
