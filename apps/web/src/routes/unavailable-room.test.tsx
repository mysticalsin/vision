import { screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Reel } from '@/lib/viewer';
import { json, renderWithProviders, stubApi } from '../../test/helpers';
import { ScreeningRoom } from './viewer/ScreeningRoom';

vi.mock('@/components/player/use-player-engine', () => ({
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

vi.mock('@/components/player/use-playhead-watchdog', () => ({
  usePlayheadWatchdog: () => undefined,
}));

afterEach(() => {
  vi.unstubAllGlobals();
});

const reel: Reel = {
  title: 'Synthetic screening',
  message: null,
  expiresAt: null,
  sender: { name: 'Ada', email: 'ada@mantu.com' },
  viewerEmail: 'buyer@example.test',
  watermark: true,
  consent: { required: true, analytics: null, policyVersion: '2026-11-12' },
  items: [
    {
      videoId: 'v1',
      title: 'Synthetic story',
      durationMs: 1000,
      posterUrl: null,
      chapters: [],
      available: true,
    },
  ],
};

describe('unavailable room', () => {
  it('does not show the videos-gone headline while a video plays', async () => {
    stubApi({
      '/api/public/s/tok/room': () => json({ available: false }),
    });
    renderWithProviders(
      <ScreeningRoom
        token="tok"
        reel={reel}
        onGone={() => undefined}
        onSessionLost={() => undefined}
      />,
    );
    expect(document.querySelector('video')).toBeTruthy();
    const headline = await screen
      .findByRole('heading', { name: 'These videos are no longer available' }, { timeout: 500 })
      .catch(() => null);
    expect(headline).toBeNull();
  });

  it('numbers a film among the ones that can be played', async () => {
    stubApi({
      '/api/public/s/tok/room': () => json({ available: false }),
    });
    renderWithProviders(
      <ScreeningRoom
        token="tok"
        reel={{
          ...reel,
          items: [
            {
              videoId: 'gone',
              title: 'Gone',
              durationMs: null,
              posterUrl: null,
              chapters: [],
              available: false,
            },
            {
              videoId: 'live',
              title: 'Live film',
              durationMs: 60_000,
              posterUrl: null,
              chapters: [],
              available: true,
            },
            {
              videoId: 'also',
              title: 'Also live',
              durationMs: 60_000,
              posterUrl: null,
              chapters: [],
              available: true,
            },
          ],
        }}
        onGone={() => undefined}
        onSessionLost={() => undefined}
      />,
    );
    expect(await screen.findByRole('heading', { name: 'Live film' })).toBeVisible();
    expect(screen.getByText(/Video 1 of 2/)).toBeVisible();
  });
});
