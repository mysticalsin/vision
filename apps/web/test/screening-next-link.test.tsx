import { screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import ViewerPage from '@/routes/viewer';
import { json, renderRoutes } from './helpers';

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

function landing(title: string) {
  return {
    state: 'active' as const,
    sender: { name: 'Ada' },
    title,
    itemCount: 1,
    expiresAt: null,
  };
}

function reel(title: string) {
  return {
    title,
    message: null,
    expiresAt: null,
    sender: { name: 'Ada', email: 'ada@example.test' },
    viewerEmail: 'buyer@example.test',
    watermark: false,
    consent: { required: true, analytics: false, policyVersion: '2026-11-12' },
    items: [
      {
        videoId: 'v1',
        title,
        durationMs: 1000,
        posterUrl: null,
        chapters: [],
        available: true,
      },
    ],
  };
}

describe('the next screening', () => {
  it('opens after the previous screening has ended', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const path = String(input).split('?')[0] ?? '';
        if (path === '/api/public/s/old') return json(landing('Old screening'));
        if (path === '/api/public/s/old/reel') return json(reel('Old film'));
        if (path === '/api/public/s/old/room')
          return json({ error: { code: 'gone', message: 'ended' } }, 410);
        if (path === '/api/public/s/next') return json(landing('Next screening'));
        if (path === '/api/public/s/next/reel') return json(reel('Next film'));
        if (path === '/api/public/s/next/room')
          return json({ error: { code: 'not_found', message: 'Not found' } }, 404);
        return json({ error: { code: 'not_found', message: 'Not found' } }, 404);
      }),
    );
    const { router } = renderRoutes([{ path: '/s/:token', element: <ViewerPage /> }], ['/s/old']);
    expect(await screen.findByRole('heading', { name: 'This screening has ended' })).toBeVisible();
    await router.navigate('/s/next');
    expect(await screen.findByRole('heading', { level: 1, name: 'Next film' })).toBeVisible();
    expect(
      screen.queryByRole('heading', { name: 'This screening has ended' }),
    ).not.toBeInTheDocument();
  });
});
