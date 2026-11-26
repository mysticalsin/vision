import { act, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { GrantSource } from './grant-loader';
import { VisionPlayer } from './VisionPlayer';

const { usePlayerEngine, engineLoading } = vi.hoisted(() => {
  const engineLoading = {
    phase: 'loading' as 'loading' | 'ready' | 'error',
    error: null,
    levels: [] as { id: number; height: number; bitrate: number }[],
    chosen: -1,
    active: -1,
    retry: () => undefined,
    setQuality: () => undefined,
  };
  return {
    engineLoading,
    usePlayerEngine: vi.fn(() => engineLoading),
  };
});

vi.mock('./use-player-engine', () => ({
  usePlayerEngine,
}));

vi.mock('./use-playhead-watchdog', () => ({
  usePlayheadWatchdog: () => undefined,
}));

const source: GrantSource = {
  getGrant: () => Promise.reject(new Error('unused')),
};

afterEach(() => {
  usePlayerEngine.mockReset();
  usePlayerEngine.mockImplementation(() => engineLoading);
});

describe('VisionPlayer playback log', () => {
  it('sets the picture-in-picture and remote-playback content attributes', () => {
    const view = render(<VisionPlayer source={source} />);
    const video = view.container.querySelector('video');
    expect(video?.hasAttribute('disablepictureinpicture')).toBe(true);
    expect(video?.hasAttribute('disableremoteplayback')).toBe(true);
  });

  it('logs a rejected play when the position is not a number', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const view = render(<VisionPlayer source={source} />);
    const video = view.container.querySelector('video');
    if (!video) throw new Error('missing video');
    Object.defineProperty(video, 'currentTime', { configurable: true, get: () => Number.NaN });
    video.dispatchEvent(new Event('playing'));
    expect(warn).toHaveBeenCalledWith(
      'state.illegal',
      expect.objectContaining({ machine: 'playback', event: 'play' }),
    );
    warn.mockRestore();
  });

  it('reports the playhead when a timestamped video returns to the start', async () => {
    const onTime = vi.fn();
    let time = 0;
    const view = render(<VisionPlayer source={source} startAtMs={7_000} onTime={onTime} />);
    const video = view.container.querySelector('video');
    if (!video) throw new Error('missing video');
    Object.defineProperty(video, 'currentTime', { configurable: true, get: () => time });

    await act(async () => {
      video.dispatchEvent(new Event('timeupdate'));
    });
    expect(onTime).not.toHaveBeenCalled();

    time = 7;
    await act(async () => {
      video.dispatchEvent(new Event('timeupdate'));
    });
    expect(onTime).toHaveBeenCalledWith(7_000);

    onTime.mockClear();
    time = 0;
    await act(async () => {
      video.dispatchEvent(new Event('timeupdate'));
    });
    expect(onTime).toHaveBeenCalledWith(0);
  });
});

describe('VisionPlayer play control', () => {
  it('exposes only one Play button when paused and ready', () => {
    usePlayerEngine.mockReturnValue({
      ...engineLoading,
      phase: 'ready',
    });
    const view = render(<VisionPlayer source={source} />);
    expect(screen.getAllByRole('button', { name: 'Play' })).toHaveLength(1);
    expect(
      screen
        .getAllByRole('button', { hidden: true })
        .filter((b) => b.getAttribute('aria-hidden') === 'true'),
    ).toHaveLength(0);
    const center = view.container.querySelector('div[aria-hidden="true"].size-20');
    expect(center).not.toBeNull();
    expect(center?.className.split(/\s+/)).toContain('cursor-pointer');
  });
});
