import { screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import NewScreeningPage from '@/routes/screening-new';
import { reel } from '@/lib/reel';
import type { VideoCard } from '@/lib/library';
import { ADMIN, json, MEMBER, renderRoutes, signedInAs, stubApi } from './helpers';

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

  it('offers upload from an empty library only when the person can upload', async () => {
    stubApi({
      ...signedInAs({ ...ADMIN, sections: ['platform.admin', 'shares'] }),
      '/api/library': () => json({ items: [], nextCursor: null }),
      '/api/shares/delivery': () => json({ mailer: 'disabled' }),
    });
    renderRoutes([{ path: '/screenings/new', element: <NewScreeningPage /> }], ['/screenings/new']);
    expect(await screen.findByRole('link', { name: 'Upload a video' })).toHaveAttribute(
      'href',
      '/admin/upload',
    );
    expect(screen.queryByText(/Search the library below/)).not.toBeInTheDocument();
    expect(screen.getByText('No videos yet')).toBeInTheDocument();
  });

  it('does not offer upload from an empty library without that permission', async () => {
    stubApi({
      ...signedInAs(MEMBER),
      '/api/library': () => json({ items: [], nextCursor: null }),
      '/api/shares/delivery': () => json({ mailer: 'disabled' }),
    });
    renderRoutes([{ path: '/screenings/new', element: <NewScreeningPage /> }], ['/screenings/new']);
    expect(await screen.findByText('No videos yet')).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Upload a video' })).not.toBeInTheDocument();
    expect(screen.queryByText(/Search the library below/)).not.toBeInTheDocument();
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
