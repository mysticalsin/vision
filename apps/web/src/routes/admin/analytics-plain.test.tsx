import { screen } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';
import { json, renderRoutes, stubApi } from '../../../test/helpers';
import AnalyticsPage from './analytics';

const SINCE = Date.UTC(2026, 9, 4, 16, 44, 7);
const NOW = Date.UTC(2026, 10, 3, 16, 44, 9);

const payload = {
  days: 30,
  since: SINCE,
  now: NOW,
  totals: {
    publishedVideos: 2,
    screeningsCreated: 1,
    activeScreenings: 4,
    viewers: 3,
    opens: 5,
    plays: 6,
    watchedMs: 12_000,
    forwards: 1,
  },
  topByPlays: [],
  topByShares: [],
  topSharers: [],
  recentForwards: [],
};

describe('analytics plain language', () => {
  beforeEach(() => {
    stubApi({ '/api/admin/analytics': () => json(payload) });
  });

  it('explains the counts, the period, the unit and when the figures were read, to the minute', async () => {
    renderRoutes([{ path: '/admin/analytics', element: <AnalyticsPage /> }], ['/admin/analytics']);
    const range = await screen.findByTestId('analytics-range');
    const text = document.body.textContent ?? '';

    expect(text).not.toMatch(/this response/i);
    expect(text).not.toMatch(/first verified/i);
    expect(text).not.toMatch(/\d{2}:\d{2}:\d{2}/);

    expect(range).toHaveTextContent('4 Oct 2026, 16:44 UTC');
    expect(range).toHaveTextContent('3 Nov 2026, 16:44 UTC');
    expect(range).toHaveTextContent('30');
    expect(range).toHaveTextContent('24 hours');
    expect(range).toHaveTextContent(/read at/i);

    const windowTotals = screen.getByRole('region', { name: 'Rolling window' });
    expect(windowTotals).toHaveTextContent(/confirmed their email/i);
    expect(windowTotals).toHaveTextContent(/opened/i);
    expect(windowTotals).toHaveTextContent(/played/i);
    expect(windowTotals).toHaveTextContent('plays');
    expect(screen.getByRole('region', { name: 'Snapshot at request time' })).toHaveTextContent(
      '16:44 UTC',
    );
  });
});
