import { QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor } from '@testing-library/react';
import type { ReactElement } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ThemeProvider } from '@/lib/theme';
import { createQueryClient } from '@/lib/query';
import type { Reel } from '@/lib/viewer';
import { json, stubApi } from '../../test/helpers';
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

const calculator = {
  available: true as const,
  statement: 'Synthetic statement',
  caveats: null,
  assumptions: [{ id: 'days', name: 'Days', unit: 'days', min: 0, max: 30, value: null }],
};

function reel(analytics: boolean | null): Reel {
  return {
    title: 'Synthetic screening',
    message: null,
    expiresAt: null,
    sender: { name: 'Ada', email: 'ada@example.test' },
    viewerEmail: 'buyer@example.test',
    watermark: false,
    consent: { required: true, analytics, policyVersion: '2026-11-12' },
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
}

const ROOM = '/api/public/s/tok/room';
const OPEN = '/api/public/s/tok/room/open';

function calls(fetchMock: ReturnType<typeof stubApi>, path: string, method: 'GET' | 'POST') {
  const rows = fetchMock.mock.calls as unknown as readonly (readonly [
    RequestInfo | URL,
    { method?: string }?,
  ])[];
  return rows.filter((call) => {
    const url = String(call[0]).split('?')[0];
    return url === path && (call[1]?.method ?? 'GET') === method;
  });
}

function renderRoom(node: ReactElement) {
  const client = createQueryClient();
  const view = render(
    <ThemeProvider>
      <QueryClientProvider client={client}>{node}</QueryClientProvider>
    </ThemeProvider>,
  );
  return { client, ...view };
}

describe('calculator open on the buyer page', () => {
  it('records one open for the calculator, not for each room read or re-render', async () => {
    let read = 0;
    const fetchMock = stubApi({
      [ROOM]: () => {
        read += 1;
        return json({
          ...calculator,
          statement: read === 1 ? 'Synthetic statement' : 'Synthetic statement read again',
        });
      },
      [OPEN]: () => new Response(null, { status: 204 }),
    });
    const view = renderRoom(
      <ScreeningRoom
        token="tok"
        reel={reel(true)}
        onGone={() => undefined}
        onSessionLost={() => undefined}
      />,
    );
    expect(await screen.findByRole('heading', { name: 'Problem' })).toBeInTheDocument();
    await waitFor(() => expect(calls(fetchMock, OPEN, 'POST')).toHaveLength(1));
    expect(calls(fetchMock, ROOM, 'GET').length).toBeGreaterThan(0);
    const reads = calls(fetchMock, ROOM, 'GET').length;
    await view.client.invalidateQueries({ queryKey: ['problem-room', 'tok'] });
    await waitFor(() => expect(calls(fetchMock, ROOM, 'GET').length).toBeGreaterThan(reads));
    view.rerender(
      <ThemeProvider>
        <QueryClientProvider client={view.client}>
          <ScreeningRoom
            token="tok"
            reel={reel(true)}
            onGone={() => undefined}
            onSessionLost={() => undefined}
          />
        </QueryClientProvider>
      </ThemeProvider>,
    );
    await screen.findByRole('heading', { name: 'Problem' });
    expect(calls(fetchMock, OPEN, 'POST')).toHaveLength(1);
  });

  it('does not record an open before analytics are allowed', async () => {
    const fetchMock = stubApi({
      [ROOM]: () => json(calculator),
      [OPEN]: () => new Response(null, { status: 204 }),
    });
    const view = renderRoom(
      <ScreeningRoom
        token="tok"
        reel={reel(null)}
        onGone={() => undefined}
        onSessionLost={() => undefined}
      />,
    );
    expect(await screen.findByRole('heading', { name: 'Problem' })).toBeInTheDocument();
    await waitFor(() => expect(calls(fetchMock, ROOM, 'GET').length).toBeGreaterThan(0));
    expect(calls(fetchMock, OPEN, 'POST')).toHaveLength(0);
    view.rerender(
      <ThemeProvider>
        <QueryClientProvider client={view.client}>
          <ScreeningRoom
            token="tok"
            reel={reel(true)}
            onGone={() => undefined}
            onSessionLost={() => undefined}
          />
        </QueryClientProvider>
      </ThemeProvider>,
    );
    await waitFor(() => expect(calls(fetchMock, OPEN, 'POST')).toHaveLength(1));
    view.rerender(
      <ThemeProvider>
        <QueryClientProvider client={view.client}>
          <ScreeningRoom
            token="tok"
            reel={reel(true)}
            onGone={() => undefined}
            onSessionLost={() => undefined}
          />
        </QueryClientProvider>
      </ThemeProvider>,
    );
    expect(calls(fetchMock, OPEN, 'POST')).toHaveLength(1);
  });

  it('does not record an open when the calculator is not shown', async () => {
    const fetchMock = stubApi({
      [ROOM]: () => json({ available: false }),
      [OPEN]: () => new Response(null, { status: 204 }),
    });
    renderRoom(
      <ScreeningRoom
        token="tok"
        reel={reel(true)}
        onGone={() => undefined}
        onSessionLost={() => undefined}
      />,
    );
    await waitFor(() => expect(calls(fetchMock, ROOM, 'GET').length).toBeGreaterThan(0));
    expect(screen.queryByRole('heading', { name: 'Problem' })).toBeNull();
    expect(calls(fetchMock, OPEN, 'POST')).toHaveLength(0);
  });

  it('keeps the calculator on screen when the open request fails', async () => {
    const fetchMock = stubApi({
      [ROOM]: () => json(calculator),
      [OPEN]: () => json({ error: { code: 'internal', message: 'Synthetic open failed' } }, 500),
    });
    renderRoom(
      <ScreeningRoom
        token="tok"
        reel={reel(true)}
        onGone={() => undefined}
        onSessionLost={() => undefined}
      />,
    );
    expect(await screen.findByRole('heading', { name: 'Problem' })).toBeInTheDocument();
    await waitFor(() => expect(calls(fetchMock, OPEN, 'POST')).toHaveLength(1));
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.getByText('Synthetic statement')).toBeInTheDocument();
    expect(screen.queryByText('Synthetic open failed')).toBeNull();
  });
});
