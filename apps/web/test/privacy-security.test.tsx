import { readFileSync } from 'node:fs';
import {
  BUYER_RETENTION_MS,
  BUYER_ROOM_PURGE_NOTICE,
  refusalErasesStoredEvents,
} from '@vision/core';
import { formatUtcDateTime } from '@/lib/format';
import { cleanup, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { PrivacyNoticeFull, PrivacyNoticeShort } from '@/components/viewer/PrivacyNotice';
import { retentionPanelReading } from '@/routes/admin/privacy-security';
import { createRoutes } from '@/router';
import {
  ADMIN,
  json,
  MEMBER,
  renderRoutes,
  renderWithProviders,
  signedInAs,
  stubApi,
} from './helpers';

const privacy = {
  cookies: {
    banner: false,
    trackingCookies: false,
    trackingWaitsForAllow: true,
    necessary: [
      {
        name: '__Host-vision_session',
        purpose: 'Staff session',
        lifetime: '7 days, or 8 hours idle',
      },
      {
        name: '__Host-vision_viewer',
        purpose: 'Viewer session',
        lifetime: 'Until the screening ends, or 7 days',
      },
    ],
  },
  consentRule: {
    policyVersion: 'viewer-analytics-v1',
    recordsBeforeChoice: false,
    refusalStopsFutureEvents: true,
    refusalErasesStoredEvents: refusalErasesStoredEvents(),
    adminCanDisable: false,
  },
  videoAccess: {
    editedOn: 'screening',
    emptyLockMeans: 'anyone with the link',
    lockMeans: 'exact domains, plus invited addresses',
  },
  email: { normalises: true, maxCharacters: 254 },
  retention: {
    months: 12,
    usingDefault: false,
    appliesTo: ['view events', 'audit log'],
    fixed: [
      { data: 'sign-in codes', period: '24 hours' },
      { data: 'read notifications', period: '90 days' },
      { data: 'buyer questions', period: BUYER_ROOM_PURGE_NOTICE },
      { data: 'calculator entries', period: BUYER_ROOM_PURGE_NOTICE },
      { data: 'champion-brief text', period: BUYER_ROOM_PURGE_NOTICE },
    ],
  },
};

function stubPrivacy() {
  return stubApi({
    ...signedInAs(ADMIN),
    '/api/admin/privacy-security': () => json(privacy),
    '/api/admin/privacy-security/consents': () => json({ items: [], nextCursor: null }),
    '/api/admin/settings': () =>
      json({ retentionMonths: 12, rightsGate: 'enforce', aiProvider: 'fake' }),
    '/api/admin/allowed-domains': () => json({ items: [] }),
    '/api/admin/users': () => json({ items: [], nextCursor: null }),
  });
}

describe('privacy and security page', () => {
  it('renders the seven parts and sends a member to not-found', async () => {
    stubPrivacy();
    const page = renderRoutes(createRoutes, ['/admin/privacy-security']);
    expect(
      await screen.findByRole('heading', { name: 'Privacy and security' }),
    ).toBeInTheDocument();
    for (const label of [
      'Cookies',
      'Video access',
      'Staff access',
      'Email checks',
      'Retention',
      'Consent records',
      'Audit log',
    ]) {
      expect(screen.getByRole('tab', { name: label })).toBeInTheDocument();
    }
    page.unmount();

    const fetchMock = stubApi(signedInAs(MEMBER));
    renderRoutes(createRoutes, ['/admin/privacy-security']);
    expect(await screen.findByRole('heading', { name: 'This section exists' })).toBeInTheDocument();
    expect(
      fetchMock.mock.calls
        .map(([input]) => String(input))
        .filter((path) => path.startsWith('/api/admin')),
    ).toEqual([]);
  });

  it('wraps the settings tabs and the privacy parts inside the page width', async () => {
    stubPrivacy();
    renderRoutes(createRoutes, ['/admin/settings?tab=privacy&part=staff-access']);
    const parts = await screen.findByRole('tablist', { name: 'Privacy and security' });
    const sections = screen.getByRole('tablist', { name: 'Settings' });
    for (const list of [parts, sections]) {
      expect(list.className).toContain('flex-wrap');
      expect(list.className).toContain('max-w-full');
      expect(list.className).not.toContain('w-max');
      expect(list.parentElement?.className ?? '').not.toContain('overflow-x-auto');
    }
    for (const label of [
      'Service lines',
      'Offers',
      'Use cases',
      'Customers',
      'Not a customer',
      'Screening rooms',
      'Integrations',
      'Privacy and security',
      'AI provider',
      'Cookies',
      'Video access',
      'Staff access',
      'Email checks',
      'Retention',
      'Consent records',
      'Audit log',
    ]) {
      expect(screen.getByRole('tab', { name: label })).toBeVisible();
    }
  });

  it('opens the old retention and domain tabs on the new parts', async () => {
    stubPrivacy();
    const retention = renderRoutes(createRoutes, ['/admin/settings?tab=retention']);
    expect(
      await screen.findByRole('heading', { name: 'Privacy and security' }),
    ).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Retention' })).toBeInTheDocument();
    retention.unmount();

    stubPrivacy();
    renderRoutes(createRoutes, ['/admin/settings?tab=domains']);
    expect(await screen.findByRole('heading', { name: 'Sign-in domains' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Privacy and security' })).toBeInTheDocument();
  });

  it('depends on PR #7: a Deny erases past watch history, and the page does not say that history is kept', async () => {
    stubPrivacy();
    renderRoutes(createRoutes, ['/admin/privacy-security']);
    const cookies = await screen.findByRole('tabpanel', { name: 'Cookies' });
    const text = cookies.textContent ?? '';
    expect(text).toMatch(/no cookie banner/i);
    expect(text).toMatch(/__Host-vision_session/);
    expect(text).toMatch(/__Host-vision_viewer/);
    expect(text).toMatch(/7 days, or 8 hours idle/);
    expect(text).toMatch(/Until the screening ends, or 7 days/);
    expect(text).toMatch(/Watch tracking waits for Allow/);
    expect(text).toMatch(/stops future tracking/);
    expect(refusalErasesStoredEvents()).toBe(true);
    expect(text).toMatch(/erases that viewer's past watch history/);
    expect(text).not.toMatch(/arrives with the consent change/);
    expect(text).not.toMatch(/past watch history is kept/i);
    expect(screen.queryByRole('button', { name: /allow cookies/i })).not.toBeInTheDocument();
    expect(document.querySelector('[data-cookie-banner]')).toBeNull();
  });

  it('gives video access and email checks no save button', async () => {
    stubPrivacy();
    const video = renderRoutes(createRoutes, ['/admin/privacy-security?part=video-access']);
    expect(await screen.findByRole('heading', { name: 'Video access' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /save/i })).not.toBeInTheDocument();
    expect(screen.getByText(/anyone with the link/)).toBeInTheDocument();
    video.unmount();

    stubPrivacy();
    renderRoutes(createRoutes, ['/admin/privacy-security?part=email']);
    expect(await screen.findByRole('heading', { name: 'Email checks' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /save/i })).not.toBeInTheDocument();
    expect(screen.getByText(/254/)).toBeInTheDocument();
  });

  it('states the daily buyer purge and shows the last run or that none is recorded', async () => {
    const api = readFileSync('../../apps/api/src/routes/admin-privacy-security.ts', 'utf8');
    const page = readFileSync('src/routes/admin/privacy-security.tsx', 'utf8');
    expect(api).toContain('BUYER_ROOM_PURGE_NOTICE');
    expect(page).toContain('BUYER_ROOM_PURGE_NOTICE');
    expect(BUYER_ROOM_PURGE_NOTICE).toMatch(/do not schedule/i);
    expect(BUYER_ROOM_PURGE_NOTICE).not.toMatch(/daily scheduled job/);
    expect(api).not.toContain('Not automated yet');
    expect(page).not.toContain('Not automated yet');

    stubPrivacy();
    const empty = renderRoutes(createRoutes, ['/admin/privacy-security?part=retention']);
    expect(await screen.findByText('No retention run recorded yet.')).toBeInTheDocument();
    expect(screen.getByRole('tabpanel', { name: 'Retention' }).textContent ?? '').not.toMatch(
      /\bautomated\b/i,
    );
    empty.unmount();

    const at = Date.UTC(2026, 10, 19, 3, 0, 0);
    const counts = {
      otpChallenges: 0,
      sessions: 0,
      viewerSessions: 0,
      rateLimits: 0,
      devOutbox: 0,
      viewEvents: 0,
      auditLog: 0,
      readNotifications: 0,
      viewersAnonymised: 0,
      shareRecipients: 0,
      endedShareSessions: 0,
      abandonedUploads: 0,
      questions: 2,
      entries: 0,
      opens: 0,
      briefs: 0,
      clocks: 0,
    };
    stubApi({
      ...signedInAs(ADMIN),
      '/api/admin/privacy-security': () =>
        json({
          ...privacy,
          retention: {
            ...privacy.retention,
            lastRun: { startedAt: at, endedAt: at + 4000, outcome: 'ok', counts },
          },
        }),
      '/api/admin/privacy-security/consents': () => json({ items: [], nextCursor: null }),
      '/api/admin/settings': () =>
        json({ retentionMonths: 12, rightsGate: 'enforce', aiProvider: 'fake' }),
      '/api/admin/allowed-domains': () => json({ items: [] }),
      '/api/admin/users': () => json({ items: [], nextCursor: null }),
    });
    renderRoutes(createRoutes, ['/admin/privacy-security?part=retention']);
    expect(await screen.findByText(/Outcome ok/)).toBeInTheDocument();
    expect(screen.queryByText('No retention run recorded yet.')).not.toBeInTheDocument();
    const text = document.body.textContent ?? '';
    expect(text).toContain(formatUtcDateTime(at));
    expect(text).toContain(formatUtcDateTime(at + 4000));
    expect(text).toContain('Outcome ok');
    expect(text).toContain('Buyer questions 2');
    expect(text).not.toContain('Other tables: 0.');
    expect(text).not.toContain('Nothing was purged.');
    expect(text).not.toContain('buyer@');
  });

  it('shows a loading state instead of an empty run while retention is loading', async () => {
    stubApi({
      ...signedInAs(ADMIN),
      '/api/admin/privacy-security': () => new Promise(() => {}),
      '/api/admin/privacy-security/consents': () => json({ items: [], nextCursor: null }),
      '/api/admin/settings': () =>
        json({ retentionMonths: 12, rightsGate: 'enforce', aiProvider: 'fake' }),
      '/api/admin/allowed-domains': () => json({ items: [] }),
      '/api/admin/users': () => json({ items: [], nextCursor: null }),
    });
    renderRoutes(createRoutes, ['/admin/privacy-security?part=retention']);
    expect(await screen.findByText('Loading the retention run.')).toBeInTheDocument();
    expect(screen.queryByText('No retention run recorded yet.')).not.toBeInTheDocument();
  });

  it('shows an error and Retry when the retention request returns 500', async () => {
    stubApi({
      ...signedInAs(ADMIN),
      '/api/admin/privacy-security': () =>
        json({ error: { code: 'internal', message: 'nope' } }, 500),
      '/api/admin/privacy-security/consents': () => json({ items: [], nextCursor: null }),
      '/api/admin/settings': () =>
        json({ retentionMonths: 12, rightsGate: 'enforce', aiProvider: 'fake' }),
      '/api/admin/allowed-domains': () => json({ items: [] }),
      '/api/admin/users': () => json({ items: [], nextCursor: null }),
    });
    renderRoutes(createRoutes, ['/admin/privacy-security?part=retention']);
    expect(await screen.findByRole('alert', {}, { timeout: 8000 })).toHaveTextContent(
      /could not be loaded/i,
    );
    expect(screen.getByRole('button', { name: 'Retry' })).toBeInTheDocument();
    expect(screen.queryByText('No retention run recorded yet.')).not.toBeInTheDocument();
  });

  it('shows an offline error and Retry when the retention request cannot connect', async () => {
    stubApi({
      ...signedInAs(ADMIN),
      '/api/admin/privacy-security': () => Promise.reject(new TypeError('Failed to fetch')),
      '/api/admin/privacy-security/consents': () => json({ items: [], nextCursor: null }),
      '/api/admin/settings': () =>
        json({ retentionMonths: 12, rightsGate: 'enforce', aiProvider: 'fake' }),
      '/api/admin/allowed-domains': () => json({ items: [] }),
      '/api/admin/users': () => json({ items: [], nextCursor: null }),
    });
    renderRoutes(createRoutes, ['/admin/privacy-security?part=retention']);
    expect(await screen.findByRole('alert', {}, { timeout: 8000 })).toHaveTextContent(/offline/i);
    expect(screen.getByRole('button', { name: 'Retry' })).toBeInTheDocument();
    expect(screen.queryByText('No retention run recorded yet.')).not.toBeInTheDocument();
  });

  it('names the failed tables on a failed run and styles them as danger', async () => {
    const at = Date.UTC(2026, 10, 19, 3, 0, 0);
    stubApi({
      ...signedInAs(ADMIN),
      '/api/admin/privacy-security': () =>
        json({
          ...privacy,
          retention: {
            ...privacy.retention,
            lastRun: {
              startedAt: at,
              endedAt: at + 4000,
              outcome: 'Error',
              failed: ['sessions', 'buyerRoom'],
              counts: {
                otpChallenges: 0,
                sessions: 4,
                viewerSessions: 0,
                rateLimits: 0,
                devOutbox: 0,
                viewEvents: 0,
                auditLog: 0,
                readNotifications: 0,
                viewersAnonymised: 0,
                shareRecipients: 0,
                endedShareSessions: 0,
                abandonedUploads: 0,
                questions: 0,
                entries: 0,
                opens: 0,
                briefs: 0,
                clocks: 0,
              },
            },
          },
        }),
      '/api/admin/privacy-security/consents': () => json({ items: [], nextCursor: null }),
      '/api/admin/settings': () =>
        json({ retentionMonths: 12, rightsGate: 'enforce', aiProvider: 'fake' }),
      '/api/admin/allowed-domains': () => json({ items: [] }),
      '/api/admin/users': () => json({ items: [], nextCursor: null }),
    });
    renderRoutes(createRoutes, ['/admin/privacy-security?part=retention']);
    const alert = await screen.findByRole('alert');
    expect(alert.className).toMatch(/text-danger/);
    expect(alert.textContent).toMatch(/Staff sessions/);
    expect(alert.textContent).toMatch(/Buyer room/);
    expect(alert.textContent).toContain(formatUtcDateTime(at));
    expect(screen.queryByText('Nothing was purged.')).not.toBeInTheDocument();
  });

  it('shows the configured mode and calls the recorded run a live run', async () => {
    stubApi({
      ...signedInAs(ADMIN),
      '/api/admin/privacy-security': () =>
        json({
          ...privacy,
          retention: {
            ...privacy.retention,
            purgeMode: 'dry-run',
            purgeUnrecognised: false,
            lastRun: null,
          },
        }),
      '/api/admin/privacy-security/consents': () => json({ items: [], nextCursor: null }),
      '/api/admin/settings': () =>
        json({ retentionMonths: 12, rightsGate: 'enforce', aiProvider: 'fake' }),
      '/api/admin/allowed-domains': () => json({ items: [] }),
      '/api/admin/users': () => json({ items: [], nextCursor: null }),
    });
    renderRoutes(createRoutes, ['/admin/privacy-security?part=retention']);
    expect(await screen.findByText(/Dry run/)).toBeInTheDocument();
    expect(screen.getByText('No retention run recorded yet.')).toBeInTheDocument();
    expect(screen.getByText(/Last recorded live run/)).toBeInTheDocument();
  });

  const zeroCounts = {
    otpChallenges: 0,
    sessions: 0,
    viewerSessions: 0,
    rateLimits: 0,
    devOutbox: 0,
    viewEvents: 0,
    auditLog: 0,
    readNotifications: 0,
    viewersAnonymised: 0,
    shareRecipients: 0,
    endedShareSessions: 0,
    abandonedUploads: 0,
    questions: 0,
    entries: 0,
    opens: 0,
    briefs: 0,
    clocks: 0,
  };

  async function showRetentionRun(lastRun: Record<string, unknown>) {
    stubApi({
      ...signedInAs(ADMIN),
      '/api/admin/privacy-security': () =>
        json({
          ...privacy,
          retention: { ...privacy.retention, lastRun },
        }),
      '/api/admin/privacy-security/consents': () => json({ items: [], nextCursor: null }),
      '/api/admin/settings': () =>
        json({ retentionMonths: 12, rightsGate: 'enforce', aiProvider: 'fake' }),
      '/api/admin/allowed-domains': () => json({ items: [] }),
      '/api/admin/users': () => json({ items: [], nextCursor: null }),
    });
    renderRoutes(createRoutes, ['/admin/privacy-security?part=retention']);
  }

  it('treats a running row and a failed finish with no counts as interrupted', async () => {
    const at = Date.now();
    await showRetentionRun({
      startedAt: at,
      endedAt: at,
      outcome: 'running',
      counts: zeroCounts,
    });
    let alert = await screen.findByRole('alert');
    expect(alert.className).toMatch(/text-danger/);
    expect(alert.textContent).toMatch(/Interrupted/);
    expect(alert.textContent).toMatch(/Rows may have been deleted/);
    expect(alert.textContent).not.toMatch(/Ended/);
    expect(screen.queryByText(/Nothing was purged/)).not.toBeInTheDocument();
    expect(screen.queryByText(/Running\./)).not.toBeInTheDocument();

    cleanup();
    await showRetentionRun({
      startedAt: at,
      endedAt: at + 4000,
      outcome: 'running',
      counts: zeroCounts,
    });
    alert = await screen.findByRole('alert');
    expect(alert.textContent).toMatch(/Interrupted/);
    expect(alert.textContent).toMatch(/Rows may have been deleted/);
    expect(alert.textContent).toMatch(/Ended/);
    expect(screen.queryByText(/Nothing was purged/)).not.toBeInTheDocument();

    cleanup();
    await showRetentionRun({
      startedAt: at,
      endedAt: at,
      outcome: 'Error',
      counts: zeroCounts,
    });
    alert = await screen.findByRole('alert');
    expect(alert.className).toMatch(/text-danger/);
    expect(alert.textContent).toMatch(/Interrupted/);
    expect(alert.textContent).toMatch(/Rows may have been deleted/);
    expect(alert.textContent).not.toMatch(/Failed/);
    expect(alert.textContent).not.toMatch(/Ended/);
    expect(screen.queryByText(/Nothing was purged/)).not.toBeInTheDocument();

    cleanup();
    await showRetentionRun({
      startedAt: at,
      endedAt: at + 4000,
      outcome: 'ok',
      counts: zeroCounts,
    });
    expect(await screen.findByText('Nothing was purged.')).toBeInTheDocument();
    expect(screen.getByText(/Outcome ok/)).toBeInTheDocument();
    expect(screen.queryByText(/Rows may have been deleted/)).not.toBeInTheDocument();
    expect(screen.getByText(/Ended/)).toBeInTheDocument();
  });

  it('shows a stale running row as interrupted', async () => {
    const at = Date.now() - 16 * 60 * 1000;
    stubApi({
      ...signedInAs(ADMIN),
      '/api/admin/privacy-security': () =>
        json({
          ...privacy,
          retention: {
            ...privacy.retention,
            lastRun: {
              startedAt: at,
              endedAt: at,
              outcome: 'running',
              counts: {
                otpChallenges: 0,
                sessions: 0,
                viewerSessions: 0,
                rateLimits: 0,
                devOutbox: 0,
                viewEvents: 0,
                auditLog: 0,
                readNotifications: 0,
                viewersAnonymised: 0,
                shareRecipients: 0,
                endedShareSessions: 0,
                abandonedUploads: 0,
                questions: 1,
                entries: 0,
                opens: 0,
                briefs: 0,
                clocks: 0,
              },
            },
          },
        }),
      '/api/admin/privacy-security/consents': () => json({ items: [], nextCursor: null }),
      '/api/admin/settings': () =>
        json({ retentionMonths: 12, rightsGate: 'enforce', aiProvider: 'fake' }),
      '/api/admin/allowed-domains': () => json({ items: [] }),
      '/api/admin/users': () => json({ items: [], nextCursor: null }),
    });
    renderRoutes(createRoutes, ['/admin/privacy-security?part=retention']);
    const alert = await screen.findByRole('alert');
    expect(alert.className).toMatch(/text-danger/);
    expect(alert.textContent).toMatch(/Interrupted/);
    expect(screen.getByText(/Buyer questions 1/)).toBeInTheDocument();
    expect(screen.queryByText('Nothing was purged.')).not.toBeInTheDocument();
  });

  it('does not say other tables are zero', async () => {
    const at = Date.UTC(2026, 10, 19, 3, 0, 0);
    const counts = {
      otpChallenges: 0,
      sessions: 0,
      viewerSessions: 0,
      rateLimits: 0,
      devOutbox: 0,
      viewEvents: 0,
      auditLog: 0,
      readNotifications: 0,
      viewersAnonymised: 0,
      shareRecipients: 0,
      endedShareSessions: 0,
      abandonedUploads: 0,
      questions: 2,
      entries: 0,
      opens: 0,
      briefs: 0,
      clocks: 0,
    };
    stubApi({
      ...signedInAs(ADMIN),
      '/api/admin/privacy-security': () =>
        json({
          ...privacy,
          retention: {
            ...privacy.retention,
            lastRun: { startedAt: at, endedAt: at + 4000, outcome: 'ok', counts },
          },
        }),
      '/api/admin/privacy-security/consents': () => json({ items: [], nextCursor: null }),
      '/api/admin/settings': () =>
        json({ retentionMonths: 12, rightsGate: 'enforce', aiProvider: 'fake' }),
      '/api/admin/allowed-domains': () => json({ items: [] }),
      '/api/admin/users': () => json({ items: [], nextCursor: null }),
    });
    renderRoutes(createRoutes, ['/admin/privacy-security?part=retention']);
    expect(await screen.findByText(/Buyer questions 2/)).toBeInTheDocument();
    expect(screen.queryByText('Other tables: 0.')).not.toBeInTheDocument();
    expect(screen.queryByText('Nothing was purged.')).not.toBeInTheDocument();
  });

  it('does not say nothing was purged when any count is nonzero', async () => {
    const at = Date.UTC(2026, 10, 19, 3, 0, 0);
    for (const key of Object.keys(zeroCounts)) {
      const counts = { ...zeroCounts, [key]: 1 };
      const reading = retentionPanelReading({
        outcome: 'ok',
        startedAt: at,
        endedAt: at + 4000,
        counts,
      });
      expect(reading.nothingPurged, key).toBe(false);
      expect(reading.message, key).toBe('');
    }
    await showRetentionRun({
      startedAt: at,
      endedAt: at + 4000,
      outcome: 'ok',
      counts: { ...zeroCounts, questions: 1 },
    });
    expect(await screen.findByText(/Outcome ok/)).toBeInTheDocument();
    expect(screen.queryByText('Nothing was purged.')).not.toBeInTheDocument();
  });

  it('states the daily buyer purge on the retention tab', async () => {
    stubPrivacy();
    renderRoutes(createRoutes, ['/admin/privacy-security?part=retention']);
    expect(await screen.findByText(/00:00 BRT \(03:00 UTC\)/)).toBeInTheDocument();
    expect(screen.queryByText(/Not automated yet/)).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Audit log' })).toHaveAttribute('href', '/admin/audit');
  });

  it('lists the viewer, the time of the choice, and a next page', async () => {
    const at = 1_700_000_000_000;
    const zoned = new Intl.DateTimeFormat('en-GB', {
      day: 'numeric',
      month: 'short',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      timeZoneName: 'short',
    }).format(new Date(at));
    const cursor = `${at}:01ARZ3NDEKTSV4RRFFQ69G5FAV`;
    const paths: string[] = [];
    const fetchMock = stubPrivacy();
    fetchMock.mockImplementation(async (input: RequestInfo | URL) => {
      const url = String(input);
      paths.push(url);
      const path = url.split('?')[0] ?? '';
      if (path === '/api/me') return json({ user: ADMIN });
      if (path === '/api/notifications') return json({ items: [], nextCursor: null });
      if (path === '/api/admin/privacy-security') return json(privacy);
      if (path === '/api/admin/privacy-security/consents') {
        if (url.includes('cursor=')) return json({ items: [], nextCursor: null });
        return json({
          items: [
            {
              id: '01ARZ3NDEKTSV4RRFFQ69G5FAV',
              decidedAt: at,
              analytics: false,
              policyVersion: 'viewer-analytics-v1',
              shareTitle: 'Synthetic screening',
              email: 'buyer@client.test',
            },
          ],
          nextCursor: cursor,
        });
      }
      if (path === '/api/admin/settings') {
        return json({ retentionMonths: 12, rightsGate: 'enforce', aiProvider: 'fake' });
      }
      return json({ error: { code: 'not_found', message: 'Not found' } }, 404);
    });
    renderRoutes(createRoutes, ['/admin/privacy-security?part=consent']);
    expect(await screen.findByText(/buyer@client.test/)).toBeInTheDocument();
    expect(screen.getByText(zoned)).toBeInTheDocument();
    await userEvent.setup().click(screen.getByRole('button', { name: 'Next' }));
    await waitFor(() => expect(paths.some((path) => path.includes('cursor='))).toBe(true));
  });
});

describe('privacy notice retention', () => {
  it('takes the buyer period from the retention clock', () => {
    const source = readFileSync('src/components/viewer/PrivacyNotice.tsx', 'utf8');
    const days = BUYER_RETENTION_MS / (24 * 60 * 60 * 1000);
    expect(source).toContain('BUYER_RETENTION_MS');
    expect(source).not.toContain(`kept for ${days} days`);
    expect(source).toContain('buyerKeptFor()');
  });

  it('says 12 months when the setting is 12, and names the two session cookies', () => {
    const full = renderWithProviders(
      <PrivacyNoticeFull contact="privacy@mantu.com" retentionMonths={12} />,
    );
    const text = (full.container.textContent ?? '').replace(/\s+/g, ' ');
    expect(text).toMatch(/12 months/);
    expect(text).not.toMatch(/24 months/);
    expect(text).toMatch(/__Host-vision_viewer/);
    expect(text).toMatch(/__Host-vision_session/);
    expect(text).toMatch(
      /Watch tracking waits until you choose Allow|waits for Allow|only after you allow/i,
    );
    expect(text).toMatch(
      /Questions you ask, numbers you enter in the calculator, and champion-brief text are kept for 90 days and then deleted fully/,
    );
    expect(text).not.toMatch(/not running/);
    expect(text).not.toMatch(/kept with the screening until you ask us to delete them/);
    expect(text).toMatch(/Strictly necessary cookies only/);
    expect(text).not.toMatch(/Our sign-in provider's cookie/);
    expect(text).not.toMatch(/30 minutes/);
    full.unmount();

    const short = renderWithProviders(
      <PrivacyNoticeShort sender="Ann" fullHref="/privacy" retentionMonths={12} />,
    );
    expect(short.container.textContent).toMatch(/12 months/);
  });
});
