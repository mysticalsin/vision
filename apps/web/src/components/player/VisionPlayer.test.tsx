import { act, render } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { GrantSource } from './grant-loader';
import { VisionPlayer } from './VisionPlayer';

vi.mock('./use-player-engine', () => ({
  usePlayerEngine: () => ({
    phase: 'loading',
    error: null,
    levels: [],
    chosen: -1,
    active: -1,
    retry: () => undefined,
    setQuality: () => undefined,
  }),
}));

vi.mock('./use-playhead-watchdog', () => ({
  usePlayheadWatchdog: () => undefined,
}));

const source: GrantSource = {
  getGrant: () => Promise.reject(new Error('unused')),
};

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
