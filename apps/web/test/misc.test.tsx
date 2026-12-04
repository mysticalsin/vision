import { screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { unreadLabel } from '@/components/shell/NotificationsBell';
import { formatBytes, formatDuration, formatRelative, initialsOf } from '@/lib/format';
import { createQueryClient, ME_KEY } from '@/lib/query';
import { ApiError } from '@/lib/api';
import { createRoutes } from '@/router';
import { json, renderRoutes, signedInAs, stubApi } from './helpers';

describe('formatters', () => {
  it('formats durations', () => {
    expect(formatDuration(75)).toBe('1:15');
    expect(formatDuration(3725)).toBe('1:02:05');
    expect(formatDuration(-4)).toBe('0:00');
  });
  it('formats sizes', () => {
    expect(formatBytes(512)).toBe('512 B');
    expect(formatBytes(1536)).toBe('1.5 KB');
    expect(formatBytes(10 * 1024 ** 3)).toBe('10.0 GB');
  });
  it('formats relative times', () => {
    const now = Date.UTC(2026, 10, 4, 12);
    expect(formatRelative(now - 3 * 3_600_000, now)).toBe('3 hours ago');
    expect(formatRelative(now + 2 * 86_400_000, now)).toBe('in 2 days');
    expect(formatRelative(now - 5_000, now)).toBe('just now');
    expect(formatRelative(now - 91_000, now)).toBe('1 minute ago');
    expect(formatRelative(now - 119_000, now)).toBe('1 minute ago');
    expect(formatRelative(now - 120_000, now)).toBe('2 minutes ago');
    expect(formatRelative(now + 95_000, now)).toBe('in 1 minute');
    expect(formatRelative(now + 120_000, now)).toBe('in 2 minutes');
    expect(formatRelative(now - 90 * 60_000, now)).toBe('1 hour ago');
    expect(formatRelative(now - 36 * 3_600_000, now)).toBe('yesterday');
  });
  it('derives initials from the name, else the email', () => {
    expect(initialsOf('Ada Lovelace King', 'a@x.com')).toBe('AL');
    expect(initialsOf('', 'ada@mantu.com')).toBe('A');
    expect(initialsOf(`\u202EAda Lovelace`, 'a@x.com')).toBe('AL');
    expect(initialsOf('\u202E', 'ada@mantu.com')).toBe('A');
  });
});

describe('unreadLabel()', () => {
  it('is empty with nothing unread, exact below a page and capped beyond', () => {
    expect(unreadLabel(undefined)).toBeNull();
    expect(unreadLabel({ items: [], nextCursor: null })).toBeNull();
    expect(unreadLabel({ items: [{ id: 'a' }, { id: 'b' }], nextCursor: null })).toBe('2');
    expect(unreadLabel({ items: [{ id: 'a' }], nextCursor: 'x' })).toBe('99+');
  });
});

describe('query client', () => {
  it('forgets the user when another query gets a 401, but not when the me query does', async () => {
    const client = createQueryClient();
    client.setQueryData(ME_KEY, { id: '1' });
    await client
      .fetchQuery({
        queryKey: ['x'],
        queryFn: () => Promise.reject(new ApiError(500, 'internal', 'x')),
      })
      .catch(() => {});
    expect(client.getQueryData(ME_KEY)).toEqual({ id: '1' });
    await client
      .fetchQuery({
        queryKey: ['y'],
        queryFn: () => Promise.reject(new ApiError(401, 'unauthenticated', 'x')),
      })
      .catch(() => {});
    expect(client.getQueryData(ME_KEY)).toBeNull();
  });
});

describe('route table', () => {
  it('opens a screening only at lowercase /s/:token, and its privacy notice at /s/:token/privacy', async () => {
    stubApi({
      '/api/me': () => json({ error: { code: 'unauthenticated' } }, 401),
      '/api/public/s/abc123': () =>
        json({
          state: 'active',
          sender: { name: 'Sam Staff' },
          title: 'Q4 demo',
          message: null,
          itemCount: 1,
          expiresAt: null,
        }),
      '/api/public/s/abc123/reel': () => json({ error: { code: 'unauthenticated' } }, 401),
      '/api/public/meta': () => json({ privacyContactEmail: 'privacy@mantu.com' }),
    });
    const lower = renderRoutes(createRoutes, ['/s/abc123']);
    expect(
      await screen.findByRole('heading', { name: /Sam Staff shared 1 video with you/ }),
    ).toBeInTheDocument();
    lower.unmount();

    const privacy = renderRoutes(createRoutes, ['/s/abc123/privacy']);
    expect(await screen.findByRole('heading', { name: 'Privacy notice' })).toBeInTheDocument();
    privacy.unmount();

    renderRoutes(createRoutes, ['/S/abc123']);
    expect(await screen.findByRole('heading', { name: 'Page not found' })).toBeInTheDocument();
  });

  it('hides the Admin navigation from members and shows it to admins', async () => {
    stubApi(signedInAs({ id: '1', email: 'm@mantu.com', name: 'M', role: 'member' }));
    const member = renderRoutes(createRoutes, ['/']);
    expect(await screen.findByRole('heading', { level: 1, name: 'Library' })).toBeInTheDocument();
    expect(screen.queryByText('Admin', { exact: true })).not.toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Upload' })).not.toBeInTheDocument();
    member.unmount();

    stubApi(signedInAs({ id: '2', email: 'a@mantu.com', name: 'A', role: 'admin' }));
    renderRoutes(createRoutes, ['/']);
    expect(await screen.findByRole('link', { name: 'Upload' })).toBeInTheDocument();
    expect(screen.queryByText('Admin', { exact: true })).not.toBeInTheDocument();
  });

  it('answers a member opening an admin page with not-found and requests nothing under /api/admin', async () => {
    const fetchMock = stubApi(
      signedInAs({ id: '1', email: 'm@mantu.com', name: 'M', role: 'member' }),
    );
    renderRoutes(createRoutes, ['/admin/users']);
    expect(await screen.findByRole('heading', { name: 'This section exists' })).toBeInTheDocument();
    expect(screen.queryByRole('heading', { level: 1, name: 'Users' })).not.toBeInTheDocument();
    const paths = fetchMock.mock.calls.map(([input]) => String(input));
    expect(paths.filter((p) => p.startsWith('/api/admin'))).toEqual([]);
  });

  it('lets an admin through to the admin page', async () => {
    stubApi(signedInAs({ id: '2', email: 'a@mantu.com', name: 'A', role: 'admin' }));
    renderRoutes(createRoutes, ['/admin/users']);
    expect(await screen.findByRole('heading', { level: 1, name: 'Users' })).toBeInTheDocument();
  });
});
