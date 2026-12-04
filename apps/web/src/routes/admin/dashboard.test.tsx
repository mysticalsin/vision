import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { json, renderRoutes, stubApi } from '../../../test/helpers';
import DashboardPage from './dashboard';

const GLANCE = 'Processing, review and sharing at a glance.';
const TILES = ['Needs review', 'Processing', 'Failed', 'Published', 'Screenings active'] as const;

const loaded = {
  counts: {
    needsReview: 2,
    processing: 1,
    failed: 0,
    published: 4,
    screeningsActive: 3,
  },
  recentActivity: [],
};

/** A summary read that fails until `fail` is turned off, counting every attempt. */
function stubSummary(fail: { current: boolean }, calls: { n: number }) {
  return stubApi({
    '/api/admin/summary': () => {
      calls.n += 1;
      return fail.current
        ? json({ error: { code: 'internal', message: 'Something went wrong. Try again.' } }, 500)
        : json(loaded);
    },
  });
}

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

describe('dashboard when the summary returns 500', () => {
  it('shows one alert and a Try again button, and the five totals are not skeletons', async () => {
    const rejections: unknown[] = [];
    const onRejection = (reason: unknown) => {
      rejections.push(reason);
    };
    process.on('unhandledRejection', onRejection);
    const fail = { current: true };
    const calls = { n: 0 };
    stubSummary(fail, calls);
    const user = userEvent.setup();
    try {
      renderRoutes([{ path: '/admin', element: <DashboardPage /> }], ['/admin']);

      // A 500 is retried twice before the query settles, so the alert is a few seconds behind the click.
      const alert = await screen.findByRole('alert', {}, { timeout: 10_000 });
      expect(screen.getAllByRole('alert')).toHaveLength(1);
      expect(alert).toHaveTextContent('The dashboard could not be loaded');
      expect(alert).toHaveTextContent('Check your connection, then try again.');

      const totals = within(alert).getByRole('region', { name: 'Totals' });
      expect(totals.querySelector('.vx-skeleton')).toBeNull();
      for (const label of TILES) {
        expect(within(totals).getByRole('link', { name: new RegExp(label) })).toHaveTextContent(
          'Not available',
        );
      }

      const before = calls.n;
      fail.current = false;
      await user.click(within(alert).getByRole('button', { name: 'Try again' }));
      await waitFor(() => expect(calls.n).toBeGreaterThan(before));
      expect(await screen.findByRole('link', { name: /Published/ })).toHaveTextContent('4');
      expect(screen.queryByRole('alert')).toBeNull();
      expect(
        screen.getByRole('region', { name: 'Totals' }).querySelector('.vx-skeleton'),
      ).toBeNull();
      expect(rejections).toEqual([]);
    } finally {
      process.off('unhandledRejection', onRejection);
    }
  }, 15_000);

  it('replaces the previous totals with Not available when a later read fails', async () => {
    const fail = { current: false };
    const calls = { n: 0 };
    stubApi({
      '/api/admin/summary': () => {
        calls.n += 1;
        return fail.current
          ? json({ error: { code: 'internal', message: 'Something went wrong. Try again.' } }, 500)
          : json({
              counts: {
                needsReview: 2,
                processing: 0,
                failed: 0,
                published: 41,
                screeningsActive: 7,
              },
              recentActivity: [],
            });
      },
    });
    const { client } = renderRoutes([{ path: '/admin', element: <DashboardPage /> }], ['/admin']);

    await waitFor(() =>
      expect(screen.getByRole('link', { name: /Published/ })).toHaveTextContent('41'),
    );
    const before = calls.n;
    fail.current = true;
    await client.refetchQueries({ queryKey: ['admin', 'summary'] }).catch(() => undefined);

    const alert = await screen.findByRole('alert', {}, { timeout: 10_000 });
    expect(screen.getAllByRole('alert')).toHaveLength(1);
    const totals = within(alert).getByRole('region', { name: 'Totals' });
    expect(totals.querySelector('.vx-skeleton')).toBeNull();
    for (const label of TILES) {
      expect(within(totals).getByRole('link', { name: new RegExp(label) })).toHaveTextContent(
        'Not available',
      );
    }
    expect(totals).not.toHaveTextContent('41');
    expect(calls.n).toBeGreaterThan(before);
  }, 15_000);
});
