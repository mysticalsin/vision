import { renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { usePlayheadWatchdog } from './use-playhead-watchdog';

/** A <video> whose state the test controls (jsdom has no media pipeline). */
function fakeVideo(state: {
  paused: boolean;
  ended: boolean;
  seeking: boolean;
  readyState: number;
  currentTime: number;
  bufferedStart?: number;
}) {
  const el = document.createElement('video');
  for (const key of ['paused', 'ended', 'seeking', 'readyState'] as const) {
    Object.defineProperty(el, key, { get: () => state[key], configurable: true });
  }
  Object.defineProperty(el, 'currentTime', {
    get: () => state.currentTime,
    set: (value: number) => {
      state.currentTime = value;
    },
    configurable: true,
  });
  Object.defineProperty(el, 'buffered', {
    get: () => ({
      length: state.bufferedStart === undefined ? 0 : 1,
      start: () => state.bufferedStart ?? 0,
      end: () => (state.bufferedStart ?? 0) + 10,
    }),
  });
  const pause = vi.fn(() => void (state.paused = true));
  const play = vi.fn(() => {
    state.paused = false;
    return Promise.resolve();
  });
  el.pause = pause;
  el.play = play;
  return { el, pause, play };
}

describe('usePlayheadWatchdog', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  const base = { paused: false, ended: false, seeking: false, readyState: 4, currentTime: 0.3 };

  it('restarts a video whose playhead has not moved for two seconds while it should be playing', () => {
    const state = { ...base };
    const { el, pause, play } = fakeVideo(state);
    renderHook(() => usePlayheadWatchdog({ current: el }));
    vi.advanceTimersByTime(2_000);
    expect(pause).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1_000);
    expect(pause).toHaveBeenCalledTimes(1);
    expect(play).toHaveBeenCalledTimes(1);
  });

  it('restarts playback when a seek never settles and the playhead stays at the gap', () => {
    // Measured on Playwright WebKit 27.2: after Space, hls.js skips the fixture's 0.2s start gap
    // and currentTime stays at 0.3 with seeking still true, paused false and readyState 4.
    const state = { ...base, seeking: true, currentTime: 0.3, bufferedStart: 0.2 };
    const { el, pause, play } = fakeVideo(state);
    renderHook(() => usePlayheadWatchdog({ current: el }));
    vi.advanceTimersByTime(3_000);
    expect(state.currentTime).toBe(0.2);
    expect(pause).toHaveBeenCalled();
    expect(play).toHaveBeenCalled();
  });

  it('stands down while a resume is still pending, so a stuck far seek is not snapped to the start', () => {
    const state = { ...base, seeking: true, currentTime: 0.3, bufferedStart: 0.2 };
    const { el, pause, play } = fakeVideo(state);
    const hold = { current: { pending: true } };
    renderHook(() => usePlayheadWatchdog({ current: el }, hold));
    vi.advanceTimersByTime(3_000);
    expect(state.currentTime).toBe(0.3);
    expect(pause).not.toHaveBeenCalled();
    expect(play).not.toHaveBeenCalled();
  });

  it('does not rewind a stuck seek that is already past the start gap', () => {
    const state = { ...base, seeking: true, currentTime: 8, bufferedStart: 0.2 };
    const { el, pause } = fakeVideo(state);
    renderHook(() => usePlayheadWatchdog({ current: el }));
    vi.advanceTimersByTime(3_000);
    expect(state.currentTime).toBe(8);
    expect(pause).toHaveBeenCalled();
  });

  it('leaves a moving, paused, buffering or ended video alone', () => {
    const state = { ...base };
    const { el, pause } = fakeVideo(state);
    renderHook(() => usePlayheadWatchdog({ current: el }));
    for (let i = 0; i < 6; i++) {
      state.currentTime += 1; // moving
      vi.advanceTimersByTime(1_000);
    }
    state.currentTime = 9;
    for (const patch of [{ paused: true }, { readyState: 2 }, { ended: true }]) {
      Object.assign(state, base, { currentTime: 9 }, patch);
      vi.advanceTimersByTime(6_000);
    }
    expect(pause).not.toHaveBeenCalled();
  });
});
