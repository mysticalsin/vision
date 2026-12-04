import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { createRoutes } from '@/router';
import { ADMIN, json, renderRoutes, signedInAs, stubApi } from './helpers';

const SENTENCE =
  'A teammate signs in with an email code once their email domain is allowed in Settings, Privacy and security, Staff access.';
const STAFF_ACCESS = '/admin/settings?tab=privacy&part=staff-access';

const CALLER = {
  ...ADMIN,
  email: 'ada.admin@example.invalid',
  name: 'Ada Admin',
  roles: [{ id: 'role_admin', name: 'Admin' }],
  createdAt: 1,
  lastLoginAt: 1,
  disabledAt: null,
};

const NEW_MEMBER = {
  id: '01MEMBER00000000000000001',
  email: 'ada.member@example.invalid',
  name: 'Ada Member',
  role: 'member' as const,
  roles: [{ id: 'role_manager', name: 'Manager' }],
  createdAt: 2,
  lastLoginAt: 2,
  disabledAt: null,
};

const PUBLISHED = {
  id: '01VIDEO0000000000000000001',
  title: 'Published story',
  section: 'anonymised',
  posterUrl: null,
  durationMs: 10_000,
  serviceLine: null,
  offer: null,
  language: 'en',
  customers: [],
  ownerName: null,
  publishedAt: 1,
};

const QUEUE_ITEM = {
  videoId: '01JWAIT0000000000000000001',
  versionId: '01JWAIT0000000000000000002',
  versionNumber: 1,
  title: 'Queued story',
  posterUrl: null,
  uploadedAt: 1,
  uploadedBy: null,
  isNewVersion: false,
  detections: { pending: 0, total: 0 },
};

const PROCESSING = {
  id: '01JPROC0000000000000000001',
  title: 'Still processing',
  status: 'processing',
  section: null,
  currentVersionId: '01JPROC0000000000000000002',
  publishedVersionId: null,
  createdAt: 1,
  updatedAt: 1,
  publishedAt: null,
  currentVersion: { number: 1, status: 'processing', error: null },
  pendingDetections: 0,
};

function libraryHandlers(options: { items?: unknown[]; queue?: unknown[]; videos?: unknown[] }) {
  return {
    '/api/library': () => json({ items: options.items ?? [], nextCursor: null }),
    '/api/taxonomy': () =>
      json({ serviceLines: [], offers: [], useCases: [], languages: [], owners: [] }),
    '/api/admin/review-queue': () => json({ items: options.queue ?? [] }),
    '/api/admin/videos': () => json({ items: options.videos ?? [], nextCursor: null }),
    '/api/videos/01VIDEO0000000000000000001': () => json({ ...PUBLISHED, summary: null }),
  };
}

function roleCell(email: string) {
  const row = screen.getByRole('row', { name: new RegExp(email) });
  return (within(row).getAllByRole('cell')[0]?.textContent ?? '').trim();
}

async function menuRole() {
  const user = userEvent.setup();
  await user.click(screen.getByRole('button', { name: /Account menu/ }));
  const menu = await screen.findByRole('menu');
  return (menu.querySelectorAll('span')[2]?.textContent ?? '').trim();
}

describe('library empty state when a video is not published', () => {
  it('says a needs-review video is waiting and links to the review queue', async () => {
    stubApi({
      ...signedInAs(ADMIN),
      ...libraryHandlers({ queue: [QUEUE_ITEM] }),
    });
    renderRoutes(createRoutes, ['/']);
    expect(await screen.findByRole('heading', { name: 'Waiting for review' })).toBeInTheDocument();
    expect(
      screen.getByText(
        'A video is waiting for review. It appears in the library once it is published.',
      ),
    ).toBeInTheDocument();
    expect(
      within(screen.getByRole('main')).getByRole('link', { name: 'Review queue' }),
    ).toHaveAttribute('href', '/admin/review');
    expect(screen.queryByRole('heading', { name: 'No videos yet' })).not.toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Upload a video' })).not.toBeInTheDocument();
    expect(screen.queryByText('Queued story')).not.toBeInTheDocument();
  });

  it('says the same when the only video is still unpublished', async () => {
    stubApi({
      ...signedInAs(ADMIN),
      ...libraryHandlers({ videos: [PROCESSING] }),
    });
    renderRoutes(createRoutes, ['/']);
    expect(await screen.findByRole('heading', { name: 'Waiting for review' })).toBeInTheDocument();
    expect(
      within(screen.getByRole('main')).getByRole('link', { name: 'Review queue' }),
    ).toBeInTheDocument();
    expect(screen.queryByText('Still processing')).not.toBeInTheDocument();
  });

  it('keeps the upload empty state when nothing is waiting', async () => {
    stubApi({ ...signedInAs(ADMIN), ...libraryHandlers({}) });
    renderRoutes(createRoutes, ['/']);
    expect(await screen.findByRole('heading', { name: 'No videos yet' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Upload a video' })).toHaveAttribute(
      'href',
      '/admin/upload',
    );
  });

  it('keeps a published video on the library even if another version is in review', async () => {
    stubApi({
      ...signedInAs(ADMIN),
      ...libraryHandlers({ items: [PUBLISHED], queue: [QUEUE_ITEM] }),
    });
    renderRoutes(createRoutes, ['/']);
    expect(await screen.findByRole('heading', { name: 'Published story' })).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Waiting for review' })).not.toBeInTheDocument();
  });
});

describe('how a second person joins', () => {
  it('explains the email code when the list is empty', async () => {
    stubApi({
      ...signedInAs(ADMIN),
      '/api/admin/users': () => json({ items: [], nextCursor: null }),
    });
    renderRoutes(createRoutes, ['/admin/users']);
    expect(
      await screen.findByRole('link', { name: 'Settings, Privacy and security, Staff access' }),
    ).toHaveAttribute('href', STAFF_ACCESS);
    expect(screen.getByRole('main')).toHaveTextContent(SENTENCE);
    expect(
      screen.queryByText('People appear here after their first sign-in.'),
    ).not.toBeInTheDocument();
  });

  it('explains the email code when the list is only the caller', async () => {
    stubApi({
      ...signedInAs(ADMIN),
      '/api/admin/users': () => json({ items: [CALLER], nextCursor: null }),
    });
    renderRoutes(createRoutes, ['/admin/users']);
    expect(
      await screen.findByRole('link', { name: 'Settings, Privacy and security, Staff access' }),
    ).toHaveAttribute('href', STAFF_ACCESS);
    expect(screen.getByRole('main')).toHaveTextContent(SENTENCE);
    expect(screen.getAllByText(/\(you\)/).length).toBeGreaterThan(0);
  });

  it('stays quiet once another person is on the list', async () => {
    stubApi({
      ...signedInAs(ADMIN),
      '/api/admin/users': () => json({ items: [CALLER, NEW_MEMBER], nextCursor: null }),
    });
    renderRoutes(createRoutes, ['/admin/users']);
    expect((await screen.findAllByText(NEW_MEMBER.email)).length).toBeGreaterThan(0);
    expect(screen.getByRole('main')).not.toHaveTextContent(SENTENCE);
  });
});

describe('account menu role', () => {
  it('matches the Users row label for a new member', async () => {
    stubApi({
      ...signedInAs(ADMIN),
      '/api/admin/users': () => json({ items: [CALLER, NEW_MEMBER], nextCursor: null }),
    });
    const users = renderRoutes(createRoutes, ['/admin/users']);
    expect((await screen.findAllByText(NEW_MEMBER.email)).length).toBeGreaterThan(0);
    const rowLabel = roleCell(NEW_MEMBER.email);
    users.unmount();

    stubApi({
      '/api/me': () =>
        json({
          user: {
            id: NEW_MEMBER.id,
            email: NEW_MEMBER.email,
            name: NEW_MEMBER.name,
            role: 'member',
            sections: ['videos', 'shares'],
            roles: NEW_MEMBER.roles,
          },
        }),
      '/api/notifications': () => json({ items: [], nextCursor: null }),
      ...libraryHandlers({}),
    });
    renderRoutes(createRoutes, ['/']);
    await screen.findByRole('heading', { level: 1, name: 'Library' });
    expect(await menuRole()).toBe(rowLabel);
    expect(rowLabel).toBe('Manager');
  });

  it('matches a row with more than one role, and No role when none are assigned', async () => {
    const both = {
      ...NEW_MEMBER,
      roles: [
        { id: 'role_director', name: 'Director' },
        { id: 'role_manager', name: 'Manager' },
      ],
    };
    stubApi({
      ...signedInAs(ADMIN),
      '/api/admin/users': () => json({ items: [both], nextCursor: null }),
    });
    const users = renderRoutes(createRoutes, ['/admin/users']);
    expect((await screen.findAllByText(both.email)).length).toBeGreaterThan(0);
    const rowLabel = roleCell(both.email);
    expect(rowLabel).toBe('Director, Manager');
    users.unmount();

    stubApi({
      '/api/me': () =>
        json({
          user: {
            id: both.id,
            email: both.email,
            name: both.name,
            role: 'member',
            sections: ['videos', 'shares'],
            roles: both.roles,
          },
        }),
      '/api/notifications': () => json({ items: [], nextCursor: null }),
      ...libraryHandlers({}),
    });
    const menu = renderRoutes(createRoutes, ['/']);
    await screen.findByRole('heading', { level: 1, name: 'Library' });
    expect(await menuRole()).toBe(rowLabel);
    menu.unmount();

    const none = {
      ...NEW_MEMBER,
      id: '01MEMBER00000000000000002',
      roles: [] as { id: string; name: string }[],
    };
    stubApi({
      ...signedInAs(ADMIN),
      '/api/admin/users': () => json({ items: [none], nextCursor: null }),
    });
    const empty = renderRoutes(createRoutes, ['/admin/users']);
    expect((await screen.findAllByText(none.email)).length).toBeGreaterThan(0);
    const emptyLabel = roleCell(none.email);
    expect(emptyLabel).toBe('No role');
    empty.unmount();

    stubApi({
      '/api/me': () =>
        json({
          user: {
            id: none.id,
            email: none.email,
            name: none.name,
            role: 'member',
            sections: ['videos', 'shares'],
            roles: [],
          },
        }),
      '/api/notifications': () => json({ items: [], nextCursor: null }),
      ...libraryHandlers({}),
    });
    renderRoutes(createRoutes, ['/']);
    await screen.findByRole('heading', { level: 1, name: 'Library' });
    expect(await menuRole()).toBe(emptyLabel);
  });
});

describe('a real section the caller cannot open', () => {
  it('says the section exists for /admin and /knowledge, and keeps a 404 for an unknown route', async () => {
    const fetchMock = stubApi({
      ...signedInAs({
        id: '01MEMBER00000000000000001',
        email: 'ada.member@example.invalid',
        name: 'Ada Member',
        role: 'member',
      }),
      '/api/admin/knowledge/items': () =>
        json({ items: [{ id: 'secret', title: 'Secret customer story' }] }),
      '/api/admin/users': () =>
        json({
          items: [{ ...NEW_MEMBER, email: 'hidden.person@example.invalid' }],
          nextCursor: null,
        }),
    });
    const admin = renderRoutes(createRoutes, ['/admin']);
    expect(await screen.findByRole('heading', { name: 'This section exists' })).toBeInTheDocument();
    expect(screen.getByText('An admin can grant access.')).toBeInTheDocument();
    expect(
      screen.queryByText('This page does not exist, or you do not have access to it.'),
    ).not.toBeInTheDocument();
    expect(screen.queryByText('Secret customer story')).not.toBeInTheDocument();
    expect(screen.queryByText('hidden.person@example.invalid')).not.toBeInTheDocument();
    const adminPaths = fetchMock.mock.calls.map(([input]) => String(input).split('?')[0] ?? '');
    admin.unmount();

    const knowledgeMock = stubApi({
      ...signedInAs({
        id: '01A',
        email: 'ada.member@example.invalid',
        name: 'Ada Member',
        role: 'member',
      }),
      '/api/admin/knowledge/items': () =>
        json({ items: [{ id: 'secret', title: 'Secret customer story' }] }),
    });
    const knowledge = renderRoutes(createRoutes, ['/knowledge']);
    expect(await screen.findByRole('heading', { name: 'This section exists' })).toBeInTheDocument();
    expect(screen.getByText('An admin can grant access.')).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Knowledge' })).not.toBeInTheDocument();
    expect(screen.queryByText('Secret customer story')).not.toBeInTheDocument();
    const knowledgePaths = knowledgeMock.mock.calls.map(
      ([input]) => String(input).split('?')[0] ?? '',
    );
    knowledge.unmount();

    stubApi({ '/api/me': () => json({ error: { code: 'unauthenticated' } }, 401) });
    renderRoutes(createRoutes, ['/no/such/page']);
    expect(await screen.findByRole('heading', { name: 'Page not found' })).toBeInTheDocument();
    expect(
      screen.getByText('This page does not exist, or the link has changed.'),
    ).toBeInTheDocument();
    expect(screen.queryByText('An admin can grant access.')).not.toBeInTheDocument();

    expect(
      [...adminPaths, ...knowledgePaths].filter((path) => path.startsWith('/api/admin')),
    ).toEqual([]);
  });
});
