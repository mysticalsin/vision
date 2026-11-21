import { screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import NewScreeningPage from '@/routes/screening-new';
import { reel } from '@/lib/reel';
import type { VideoCard } from '@/lib/library';
import { json, renderRoutes, stubApi } from './helpers';

const video: VideoCard = {
  id: '01ARZ3NDEKTSV4RRFFQ69G5FAV',
  title: 'Northwind freight story',
  section: 'anonymised',
  posterUrl: null,
  durationMs: 12_000,
  serviceLine: null,
  offer: null,
  language: 'en',
  customers: [],
  ownerName: null,
  publishedAt: 1,
};

describe('new screening copy', () => {
  beforeEach(() => {
    sessionStorage.clear();
    reel.clear();
    reel.reload();
    vi.stubGlobal(
      'ResizeObserver',
      class {
        observe() {}
        unobserve() {}
        disconnect() {}
      },
    );
  });

  it('does not say there are no videos while the library lists one', async () => {
    stubApi({
      '/api/library': () => json({ items: [video], nextCursor: null }),
      '/api/shares/delivery': () => json({ mailer: 'dev-outbox' }),
    });
    renderRoutes([{ path: '/screenings/new', element: <NewScreeningPage /> }], ['/screenings/new']);
    expect(await screen.findByText('Northwind freight story')).toBeInTheDocument();
    expect(
      screen.queryByText('No videos yet. Search the library below to add the first one.'),
    ).not.toBeInTheDocument();
  });

  it('does not promise an email when the mailer is off', async () => {
    stubApi({
      '/api/library': () => json({ items: [], nextCursor: null }),
      '/api/shares/delivery': () => json({ mailer: 'disabled' }),
    });
    renderRoutes([{ path: '/screenings/new', element: <NewScreeningPage /> }], ['/screenings/new']);
    expect((await screen.findAllByText(/email is off/i)).length).toBeGreaterThan(0);
    expect(screen.queryByText(/gets the link by email/i)).not.toBeInTheDocument();
  });
});
