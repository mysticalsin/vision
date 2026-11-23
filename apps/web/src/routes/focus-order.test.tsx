import { screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { Reel } from '@/lib/viewer';
import { renderWithProviders } from '../../test/helpers';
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

describe('screening focus order', () => {
  it('reaches Allow before the player', () => {
    renderWithProviders(
      <ScreeningRoom
        token="tok"
        reel={reel}
        onGone={() => undefined}
        onSessionLost={() => undefined}
      />,
    );
    const allow = screen.getByRole('button', { name: 'Allow' });
    const video = document.querySelector('video');
    if (!video) throw new Error('missing video');
    expect(allow.compareDocumentPosition(video) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });
});
