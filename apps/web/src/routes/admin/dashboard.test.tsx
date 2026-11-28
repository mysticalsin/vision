import { screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { json, renderRoutes, stubApi } from '../../../test/helpers';
import DashboardPage from './dashboard';

const GLANCE = 'Processing, review and sharing at a glance.';

describe('dashboard header', () => {
  it('names the page and leaves the totals to the tiles', async () => {
    stubApi({
      '/api/admin/summary': () =>
        json({
          counts: {
            needsReview: 1,
            processing: 0,
            failed: 0,
            published: 2,
            screeningsActive: 3,
          },
          recentActivity: [],
        }),
    });
    renderRoutes([{ path: '/admin', element: <DashboardPage /> }], ['/admin']);
    expect(await screen.findByRole('heading', { level: 1, name: 'Dashboard' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /Needs review/ })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /Processing/ })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /Screenings active/ })).toBeInTheDocument();
    expect(screen.queryByText(GLANCE)).not.toBeInTheDocument();
  });
});
