import { useEffect, type RefObject } from 'react';

const CHECK_MS = 1_000;
/** Consecutive checks with a motionless playhead before the video is nudged. */
const FROZEN_CHECKS = 2;

/**
 * Safari's media clock occasionally never starts although the video reports `playing` with data buffered (seen
 * right after hls.js steps over the small gap at the start of the stream). WebKit can also leave `seeking` true
 * on that jump, so the playhead sits on the skip target. A playhead that has not moved for two seconds while the
 * video is supposed to be running and has data is restarted. A stuck seek is pointed at the first buffered sample
 * first, which is the timestamp the decoder actually has.
 */
export function usePlayheadWatchdog(
  video: RefObject<HTMLVideoElement | null>,
  /** While a resume is pending, leave the playhead alone. A far seek still sits on the start gap. */
  resumeHold?: RefObject<{ pending: boolean }>,
): void {
  useEffect(() => {
    const el = video.current;
    if (!el) return;
    let last = -1;
    let frozen = 0;
    const timer = setInterval(() => {
      if (resumeHold?.current.pending) {
        last = -1;
        frozen = 0;
        return;
      }
      const playing =
        !el.paused &&
        !el.ended &&
        el.readyState >= HTMLMediaElement.HAVE_FUTURE_DATA &&
        document.visibilityState === 'visible';
      if (!playing) {
        last = -1;
        frozen = 0;
        return;
      }
      frozen = el.currentTime === last ? frozen + 1 : 0;
      last = el.currentTime;
      if (frozen >= FROZEN_CHECKS) {
        frozen = 0;
        // Only the start-gap skip lands just after the first buffered sample. A stuck seek later in the
        // video must not be pulled back to the beginning.
        if (el.seeking && el.buffered.length > 0) {
          const start = el.buffered.start(0);
          if (el.currentTime >= start && el.currentTime - start <= 0.5) el.currentTime = start;
        }
        el.pause();
        el.play().catch(() => undefined);
      }
    }, CHECK_MS);
    return () => clearInterval(timer);
  }, [video, resumeHold]);
}
