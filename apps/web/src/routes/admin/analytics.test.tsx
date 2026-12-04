import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { formatUtcMinute } from '@/lib/format';
import { json, renderRoutes, stubApi } from '../../../test/helpers';
import AnalyticsPage from './analytics';

const SINCE = Date.UTC(2026, 9, 4, 16, 44, 0);
const NOW = Date.UTC(2026, 10, 3, 16, 44, 0);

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

describe('admin analytics labels', () => {
  beforeEach(() => {
    stubApi({ '/api/admin/analytics': () => json(payload) });
  });

  it('shows the returned UTC window and keeps first verification distinct from the snapshot', async () => {
    renderRoutes([{ path: '/admin/analytics', element: <AnalyticsPage /> }], ['/admin/analytics']);

    const range = await screen.findByTestId('analytics-range');
    expect(range).toHaveTextContent(
      `From ${formatUtcMinute(SINCE)} through ${formatUtcMinute(NOW)}. The start is included. This is 30 days of 24 hours, in UTC. Figures were read at ${formatUtcMinute(NOW)}.`,
    );
    expect(range.querySelector('time')).toHaveAttribute('dateTime', '2026-10-04T16:44:00.000Z');

    const snapshot = screen.getByRole('region', { name: 'Snapshot at request time' });
    expect(snapshot).toHaveTextContent('Published videos');
    expect(snapshot).toHaveTextContent('Active screenings');
    expect(snapshot).toHaveTextContent(`Count of the library at ${formatUtcMinute(NOW)}.`);
    expect(snapshot).not.toHaveTextContent('First verified');
    expect(snapshot).not.toHaveTextContent('In this window');

    const windowTotals = screen.getByRole('region', { name: 'Rolling window' });
    expect(windowTotals).toHaveTextContent('New viewers');
    expect(windowTotals).toHaveTextContent('New forwards');
    expect(windowTotals).toHaveTextContent('confirmed their email');
    expect(windowTotals).toHaveTextContent('Opens');
    expect(windowTotals).toHaveTextContent('these 30 days');
    expect(windowTotals).not.toHaveTextContent('As of');
    expect(screen.queryByRole('region', { name: /Totals, last/ })).toBeNull();
    expect(screen.getByRole('button', { name: '365 days' })).toBeInTheDocument();
    expect(
      screen.getByText('No one confirmed a forwarded link for the first time in this period.'),
    ).toBeInTheDocument();

    const note = screen.getByTestId('analytics-note');
    expect(note).toHaveTextContent('confirmed their email');
    expect(note).toHaveTextContent('time watched');
    expect(note).toHaveTextContent('snapshot of the library');
  });

  it('shows the whole unnamed-member id, and still truncates a long video title', async () => {
    installAnalytics(() =>
      json({
        ...payload,
        topByPlays: [
          {
            videoId: 'v1',
            title: 'A very long video title that should still truncate',
            plays: 4,
            watchedMs: 1000,
          },
        ],
        topSharers: [
          {
            userId: '01UNNAMEDSTAFF0000000000A1',
            name: 'Unnamed member 000000A1',
            screenings: 2,
          },
          {
            userId: '01BLANKNAMEDSTAFF0000000B2',
            name: 'Unnamed member 000000B2',
            screenings: 1,
          },
        ],
      }),
    );
    renderRoutes([{ path: '/admin/analytics', element: <AnalyticsPage /> }], ['/admin/analytics']);
    const sharers = await screen.findByRole('region', { name: 'Top sharers' });
    const names = [...sharers.querySelectorAll('span.min-w-0')];
    expect(names.map((name) => name.textContent)).toEqual([
      '1.Unnamed member 000000A1',
      '2.Unnamed member 000000B2',
    ]);
    for (const name of names) {
      expect(name.className).not.toContain('truncate');
      expect(name.className).toContain('break-words');
    }
    expect(sharers.textContent ?? '').not.toContain('@');
    const played = screen.getByRole('region', { name: 'Most played videos' });
    const title = played.querySelector('span.min-w-0');
    expect(title?.textContent).toContain('A very long video title');
    expect(title?.className).toContain('truncate');
  });
});

const emptyPayload = {
  ...payload,
  totals: {
    publishedVideos: 0,
    screeningsCreated: 0,
    activeScreenings: 0,
    viewers: 0,
    opens: 0,
    plays: 0,
    watchedMs: 0,
    forwards: 0,
  },
};

/** The figure next to a tile label. The caption, which can contain 16:44:00, is the sibling after it. */
function tileFigure(region: HTMLElement, label: string): HTMLElement {
  const figure = within(region).getByText(label).nextElementSibling;
  if (!(figure instanceof HTMLElement)) throw new Error(`no figure for ${label}`);
  return figure;
}

function installAnalytics(handler: (url: string) => Response | Promise<Response>) {
  vi.stubGlobal(
    'fetch',
    vi.fn((input: RequestInfo | URL) => Promise.resolve(handler(String(input)))),
  );
}

describe('admin analytics states', () => {
  it('shows an empty window as zeros and empty lists, not as a failure', async () => {
    installAnalytics(() => json(emptyPayload));
    renderRoutes([{ path: '/admin/analytics', element: <AnalyticsPage /> }], ['/admin/analytics']);

    const range = await screen.findByTestId('analytics-range');
    expect(range).toHaveTextContent('16:44 UTC');
    expect(range).not.toHaveTextContent('16:44:00');
    const snapshot = screen.getByRole('region', { name: 'Snapshot at request time' });
    expect(tileFigure(snapshot, 'Published videos')).toHaveTextContent(/^0$/);
    expect(tileFigure(snapshot, 'Active screenings')).toHaveTextContent(/^0$/);
    const windowTotals = screen.getByRole('region', { name: 'Rolling window' });
    for (const label of ['Screenings created', 'New viewers', 'Opens', 'Plays', 'New forwards']) {
      expect(tileFigure(windowTotals, label)).toHaveTextContent(/^0$/);
    }
    expect(tileFigure(windowTotals, 'Watch time')).toHaveTextContent(/^0 s$/);
    expect(screen.getByText('No video has been played in this window.')).toBeInTheDocument();
    expect(screen.getByText('No video has been shared in this window.')).toBeInTheDocument();
    expect(screen.getByText('Nobody has created a screening in this window.')).toBeInTheDocument();
    expect(
      screen.getByText('No one confirmed a forwarded link for the first time in this period.'),
    ).toBeInTheDocument();
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.queryByTestId('analytics-pending')).toBeNull();
  });

  it('announces a load failure and retries it from the keyboard without an unhandled rejection', async () => {
    const rejections: unknown[] = [];
    const onRejection = (reason: unknown) => {
      rejections.push(reason);
    };
    process.on('unhandledRejection', onRejection);
    let fail = true;
    installAnalytics(() =>
      fail
        ? json({ error: { code: 'unavailable', message: 'Analytics is unavailable.' } }, 400)
        : json(payload),
    );
    const user = userEvent.setup();
    try {
      renderRoutes(
        [{ path: '/admin/analytics', element: <AnalyticsPage /> }],
        ['/admin/analytics'],
      );
      const alert = await screen.findByRole('alert');
      expect(alert).toHaveTextContent('Analytics could not be loaded');
      expect(alert).toHaveTextContent('Analytics is unavailable.');
      expect(screen.queryByRole('region', { name: 'Snapshot at request time' })).toBeNull();
      expect(screen.queryByTestId('analytics-range')).toBeNull();

      const retry = screen.getByRole('button', { name: 'Try again' });
      retry.focus();
      expect(retry).toHaveFocus();
      await user.keyboard('{Enter}');
      await waitFor(() => expect(screen.getByRole('button', { name: 'Try again' })).toBeEnabled());
      expect(screen.getByRole('alert')).toHaveTextContent('Analytics is unavailable.');
      expect(rejections).toEqual([]);

      fail = false;
      await user.keyboard('{Enter}');
      const range = await screen.findByTestId('analytics-range');
      expect(range).toHaveTextContent(formatUtcMinute(NOW));
      expect(screen.queryByRole('alert')).toBeNull();
      expect(rejections).toEqual([]);
    } finally {
      process.off('unhandledRejection', onRejection);
    }
  });

  it('keeps the previous window visible, and labelled as such, until the selected one arrives', async () => {
    let release: ((response: Response) => void) | undefined;
    const gate = new Promise<Response>((resolve) => {
      release = resolve;
    });
    const later = NOW + 60_000;
    const next = {
      ...payload,
      days: 90,
      since: SINCE - 60 * 86_400_000,
      now: later,
      totals: { ...payload.totals, plays: 40 },
    };
    installAnalytics((url) => (url.includes('days=90') ? gate : json(payload)));
    const user = userEvent.setup();
    renderRoutes([{ path: '/admin/analytics', element: <AnalyticsPage /> }], ['/admin/analytics']);
    await screen.findByTestId('analytics-range');

    const ninety = screen.getByRole('button', { name: '90 days' });
    ninety.focus();
    await user.keyboard('{Enter}');

    const pending = await screen.findByTestId('analytics-pending');
    expect(pending).toHaveTextContent('Loading 90 days. The figures below are still for 30 days.');
    expect(screen.getByRole('group', { name: 'Period' })).toHaveAttribute(
      'aria-describedby',
      'analytics-pending',
    );
    expect(ninety).toHaveAttribute('aria-pressed', 'true');
    const range = screen.getByTestId('analytics-range');
    expect(range).toHaveTextContent(formatUtcMinute(NOW));
    expect(range).toHaveTextContent('30 days of 24 hours, in UTC.');
    expect(range).not.toHaveTextContent(formatUtcMinute(later));
    expect(screen.getByRole('region', { name: 'Rolling window' })).toHaveTextContent('Plays6');

    if (!release) throw new Error('missing release');
    release(json(next));
    await waitFor(() =>
      expect(screen.getByTestId('analytics-range')).toHaveTextContent(
        '90 days of 24 hours, in UTC.',
      ),
    );
    expect(screen.getByTestId('analytics-range')).toHaveTextContent(formatUtcMinute(later));
    expect(screen.queryByTestId('analytics-pending')).toBeNull();
    expect(screen.getByRole('region', { name: 'Rolling window' })).toHaveTextContent('Plays40');
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('does not keep the previous window once the selected one has failed', async () => {
    installAnalytics((url) =>
      url.includes('days=365')
        ? json({ error: { code: 'unavailable', message: 'The 365 day window failed.' } }, 400)
        : json(payload),
    );
    const user = userEvent.setup();
    renderRoutes([{ path: '/admin/analytics', element: <AnalyticsPage /> }], ['/admin/analytics']);
    await screen.findByTestId('analytics-range');
    await user.click(screen.getByRole('button', { name: '365 days' }));

    const alert = await screen.findByRole('alert', {}, { timeout: 5000 });
    expect(alert).toHaveTextContent('The 365 day window failed.');
    expect(screen.queryByRole('region', { name: 'Snapshot at request time' })).toBeNull();
    expect(screen.queryByTestId('analytics-range')).toBeNull();
    expect(screen.getByRole('button', { name: '365 days' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );

    await user.click(screen.getByRole('button', { name: '30 days' }));
    expect(await screen.findByTestId('analytics-range')).toHaveTextContent(
      '30 days of 24 hours, in UTC.',
    );
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('replaces an unknown days query so the address matches the 30 day window it requests', async () => {
    const urls: string[] = [];
    installAnalytics((url) => {
      urls.push(url);
      return json(payload);
    });
    const { router } = renderRoutes(
      [{ path: '/admin/analytics', element: <AnalyticsPage /> }],
      ['/admin/analytics?days=7&from=mail'],
    );

    const range = await screen.findByTestId('analytics-range');
    expect(range).toHaveAttribute('id', 'analytics-range');
    expect(range).toHaveTextContent('This is 30 days of 24 hours, in UTC.');
    await waitFor(() => expect(router.state.location.search).not.toContain('days=7'));
    expect(router.state.location.search).toContain('from=mail');
    expect(router.state.location.search).not.toContain('days=');
    expect(urls.some((url) => url.includes('days=30'))).toBe(true);
    expect(urls.some((url) => url.includes('days=7'))).toBe(false);
    expect(screen.getByRole('button', { name: '30 days' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByRole('group', { name: 'Period' })).toHaveAttribute(
      'aria-describedby',
      'analytics-range',
    );
  });

  it('keeps a known period in the address and requests that window', async () => {
    const urls: string[] = [];
    installAnalytics((url) => {
      urls.push(url);
      return json({ ...payload, days: 90 });
    });
    const { router } = renderRoutes(
      [{ path: '/admin/analytics', element: <AnalyticsPage /> }],
      ['/admin/analytics?days=90'],
    );
    await screen.findByTestId('analytics-range');
    expect(router.state.location.search).toContain('days=90');
    expect(urls.some((url) => url.includes('days=90'))).toBe(true);
    expect(screen.getByRole('button', { name: '90 days' })).toHaveAttribute('aria-pressed', 'true');
  });
});
