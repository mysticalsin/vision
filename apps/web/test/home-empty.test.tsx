import { screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import HomePage from '@/routes/home';
import { ADMIN, MEMBER, json, renderRoutes, signedInAs, stubApi } from './helpers';

const emptyLibrary = {
  '/api/library': () => json({ items: [], nextCursor: null }),
  '/api/taxonomy': () =>
    json({ serviceLines: [], offers: [], useCases: [], languages: [], owners: [] }),
};

describe('empty library next step', () => {
  it('sends a new member to a place they can open', async () => {
    stubApi({ ...signedInAs(MEMBER), ...emptyLibrary });
    renderRoutes([{ path: '/', element: <HomePage /> }], ['/']);
    expect(await screen.findByRole('heading', { name: 'No videos yet' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Go to my screenings' })).toHaveAttribute(
      'href',
      '/screenings',
    );
    expect(screen.queryByRole('link', { name: 'Upload a video' })).not.toBeInTheDocument();
  });

  it('keeps upload for an admin and asks everyone else to wait on an admin', async () => {
    stubApi({ ...signedInAs(ADMIN), ...emptyLibrary });
    const admin = renderRoutes([{ path: '/', element: <HomePage /> }], ['/']);
    expect(await screen.findByRole('link', { name: 'Upload a video' })).toHaveAttribute(
      'href',
      '/admin/upload',
    );
    admin.unmount();

    stubApi({ ...signedInAs({ ...MEMBER, sections: ['videos'] }), ...emptyLibrary });
    renderRoutes([{ path: '/', element: <HomePage /> }], ['/']);
    expect(await screen.findByRole('heading', { name: 'No videos yet' })).toBeInTheDocument();
    expect(screen.getByText(/Ask an admin to publish a video/)).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Upload a video' })).not.toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Go to my screenings' })).not.toBeInTheDocument();
  });
});
