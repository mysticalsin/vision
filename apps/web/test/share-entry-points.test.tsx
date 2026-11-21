import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it } from 'vitest';
import { ShareTable } from '@/components/share/ShareTable';
import { reel } from '@/lib/reel';
import type { ShareListItem } from '@/lib/shares';
import { createRoutes } from '@/router';
import { json, renderRoutes, signedInAs, stubApi } from './helpers';

const VIDEO = '01ARYZ6S41TSV4RRFFQ69G5FAV';
const TITLE = 'Northwind close';

const CARD = {
  id: VIDEO,
  title: TITLE,
  section: 'anonymised' as const,
  posterUrl: null,
  durationMs: 90_000,
  serviceLine: null,
  offer: null,
  language: 'en',
  customers: [],
  ownerName: null,
  publishedAt: 1_700_000_000_000,
};

const DETAIL = {
  ...CARD,
  description: null,
  summary: 'A short summary.',
  chapters: [],
  transcript: [],
  useCases: [],
};

const ROW: ShareListItem = {
  id: '01SHARE0000000000000000001',
  title: 'Q3 screening',
  createdBy: { id: '01A', name: 'Mia' },
  createdAt: 1_700_000_000_000,
  expiresAt: null,
  revokedAt: null,
  flaggedAt: null,
  status: 'active',
  itemCount: 1,
  viewerCount: 0,
  opens: 0,
  plays: 0,
};

function signIn(sections: readonly string[]) {
  return stubApi({
    ...signedInAs({
      id: '01A',
      email: 'mia@mantu.com',
      name: 'Mia',
      role: 'member',
      sections,
    }),
    '/api/library': () => json({ items: [CARD], nextCursor: null }),
    '/api/taxonomy': () =>
      json({ serviceLines: [], offers: [], useCases: [], languages: [], owners: [] }),
    [`/api/videos/${VIDEO}`]: () => json(DETAIL),
    '/api/notifications': () =>
      json({
        items: [
          {
            id: '01NOTE00000000000000000001',
            kind: 'share_flagged',
            payload: { shareId: '01SHARE0000000000000000001' },
            createdAt: 1_700_000_000_000,
            readAt: null,
          },
        ],
        nextCursor: null,
      }),
  });
}

afterEach(() => {
  reel.clear();
});

describe('share entry points', () => {
  it('hides Share, Create screening, screening links and notification links without shares', async () => {
    reel.add(VIDEO);
    signIn(['videos']);
    const view = renderRoutes(createRoutes, ['/']);
    expect(await screen.findByRole('heading', { level: 2, name: TITLE })).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: /^Share\b/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Create screening' })).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: `Watch: ${TITLE}` })).toBeInTheDocument();

    await view.router.navigate(`/videos/${VIDEO}`);
    expect(await screen.findByRole('heading', { level: 1, name: TITLE })).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Share' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Remove from reel' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '1 video in reel' })).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Create screening' })).not.toBeInTheDocument();

    await userEvent.click(screen.getByRole('button', { name: /Notifications/ }));
    expect(await screen.findByText(/screening now includes a video/)).toBeInTheDocument();
    expect(
      screen.queryByRole('link', { name: /screening now includes a video/ }),
    ).not.toBeInTheDocument();
    view.unmount();

    signIn(['videos']);
    renderRoutes(
      [{ path: '/', element: <ShareTable items={[ROW]} showOwner={false} /> }],
      ['/'],
    );
    expect(await screen.findByText('Q3 screening')).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Q3 screening' })).not.toBeInTheDocument();
  });

  it('still offers Share, Create screening and the screening links when the person holds shares', async () => {
    reel.add(VIDEO);
    signIn(['videos', 'shares']);
    const view = renderRoutes(createRoutes, ['/']);
    expect(await screen.findByRole('link', { name: `Share: ${TITLE}` })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Create screening' })).toBeInTheDocument();
    await view.router.navigate(`/videos/${VIDEO}`);
    expect(await screen.findByRole('link', { name: 'Share' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Create screening' })).toBeInTheDocument();
    view.unmount();

    signIn(['videos', 'shares']);
    renderRoutes(
      [{ path: '/', element: <ShareTable items={[ROW]} showOwner={false} /> }],
      ['/'],
    );
    expect(await screen.findByRole('link', { name: 'Q3 screening' })).toHaveAttribute(
      'href',
      '/screenings/01SHARE0000000000000000001',
    );
  });
});
