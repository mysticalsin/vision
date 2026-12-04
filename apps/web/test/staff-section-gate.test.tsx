import { SECTIONS, SEEDED_ROLES } from '@vision/core';
import { screen, waitFor } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import {
  ADMIN_NAV,
  BID_NAV,
  KNOWLEDGE_NAV,
  STAFF_NAV,
  staffRouteGates,
} from '@/components/shell/nav';
import { assertSection, createRoutes } from '@/router';
import { json, renderRoutes, signedInAs, stubApi } from './helpers';

globalThis.ResizeObserver ??= class {
  observe() {}
  unobserve() {}
  disconnect() {}
};

const VIDEO = '01ARYZ6S41TSV4RRFFQ69G5FAV';

/** Copy shown when a signed-in user opens a real section they lack access to (PR #90). */
const SECTION_DENIED_TITLE = 'This section exists';
const SECTION_DENIED_COPY = 'An admin can grant access.';

const SHELL_API = new Set(['/api/me', '/api/notifications']);

function signIn(sections: readonly string[]) {
  return stubApi({
    ...signedInAs({
      id: '01A',
      email: 'mia@mantu.com',
      name: 'Mia',
      role: sections.includes('platform.admin') ? 'admin' : 'member',
      sections,
    }),
    // An empty customer list lets /customers/:id settle on its own not-found, not a spinner.
    '/api/library/customers': () => json({ items: [], nextCursor: null, total: 0 }),
  });
}

function address(path: string): string {
  return `/${path.replace(':id', VIDEO)}`;
}

function pageCalls(fetchMock: ReturnType<typeof signIn>): string[] {
  return fetchMock.mock.calls
    .map(([input]) => String(input).split('?')[0] ?? '')
    .filter((path) => !SHELL_API.has(path));
}

function open(sections: readonly string[], path: string) {
  const fetchMock = signIn(sections);
  const view = renderRoutes(createRoutes, [path]);
  return { fetchMock, view };
}

async function expectNotFound(sections: readonly string[], path: string) {
  const { fetchMock, view } = open(sections, path);
  expect(
    await screen.findByRole('heading', { level: 1, name: SECTION_DENIED_TITLE }),
  ).toBeInTheDocument();
  expect(screen.getByText(SECTION_DENIED_COPY)).toBeInTheDocument();
  expect(pageCalls(fetchMock)).toEqual([]);
  view.unmount();
}

const OPEN_HEADING: Record<string, string> = {
  customers: 'Customers',
  'customers/:id': 'Customer not found',
  anonymised: 'Anonymised',
  search: 'Search',
  'videos/:id': 'Video not found',
  screenings: 'My screenings',
  'screenings/new': 'New screening',
  'screenings/:id': 'Screening not found',
};

describe('staff route gates', () => {
  it('takes every gated path and its section from the staff nav', () => {
    const gates = staffRouteGates();
    expect(gates.map((gate) => gate.path)).toEqual([
      'videos/:id',
      'customers',
      'customers/:id',
      'anonymised',
      'search',
      'screenings',
      'screenings/new',
      'screenings/:id',
    ]);
    for (const item of STAFF_NAV) {
      if (item.to === '/') {
        expect(gates.some((gate) => gate.path === '')).toBe(false);
        continue;
      }
      expect(gates).toContainEqual({ path: item.to.slice(1), section: item.section });
      for (const path of item.routes ?? []) {
        expect(gates).toContainEqual({ path, section: item.section });
      }
    }
  });

  it.each(staffRouteGates().map((gate) => [gate.path, gate.section] as const))(
    '/%s is not found without %s, and the page asks for nothing',
    async (path, section) => {
      const holder = SECTIONS.filter((item) => item !== section);
      await expectNotFound(holder, address(path));

      const heading = OPEN_HEADING[path];
      if (!heading) throw new Error(`no open heading for ${path}`);
      const { view } = open([section], address(path));
      expect(await screen.findByRole('heading', { name: heading })).toBeInTheDocument();
      expect(screen.queryByRole('heading', { name: 'Page not found' })).not.toBeInTheDocument();
      view.unmount();
    },
  );

  it('still lets a manager and an admin open the library and screenings', async () => {
    const manager = SEEDED_ROLES.find((role) => role.name === 'Manager');
    const admin = SEEDED_ROLES.find((role) => role.name === 'Admin');
    expect(manager?.sections).toEqual(['videos', 'shares']);
    expect(admin?.sections).toEqual([...SECTIONS]);

    for (const sections of [manager?.sections, admin?.sections]) {
      expect(sections).toBeTruthy();
      for (const path of ['/', '/customers', '/anonymised', '/search', '/screenings'] as const) {
        const { view } = open(sections ?? [], path);
        const heading =
          path === '/'
            ? 'Library'
            : path === '/screenings'
              ? 'My screenings'
              : path === '/customers'
                ? 'Customers'
                : path === '/anonymised'
                  ? 'Anonymised'
                  : 'Search';
        expect(await screen.findByRole('heading', { name: heading })).toBeInTheDocument();
        expect(screen.queryByRole('heading', { name: 'Page not found' })).not.toBeInTheDocument();
        view.unmount();
      }
    }
  });

  it('still hides admin, knowledge and the bid pipeline from a manager', async () => {
    const manager = SEEDED_ROLES.find((role) => role.name === 'Manager');
    for (const path of ['/admin', '/admin/users', '/knowledge', '/bids']) {
      await expectNotFound(manager?.sections ?? [], path);
    }
  });

  it('keeps the nav and moves focus to the denied-section heading when /bids is denied', async () => {
    const manager = SEEDED_ROLES.find((role) => role.name === 'Manager');
    const { view } = open(manager?.sections ?? [], '/');
    expect(await screen.findByRole('heading', { level: 1, name: 'Library' })).toBeInTheDocument();
    await view.router.navigate('/bids');
    const heading = await screen.findByRole('heading', { level: 1, name: SECTION_DENIED_TITLE });
    expect(screen.getByRole('navigation', { name: 'Primary' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Library' })).toBeInTheDocument();
    await waitFor(() => expect(heading).toHaveFocus());
    // outline-none hides the global focus ring. The heading needs a visible focus-visible outline.
    expect(heading).not.toHaveClass('outline-none');
    expect(heading).toHaveClass('focus-visible:outline-2');
    expect(heading).toHaveClass('focus-visible:outline-offset-2');
    expect(heading).toHaveClass('focus-visible:outline-ring');
    view.unmount();
  });

  it('moves focus to the denied-section heading again on a later denied route', async () => {
    const calls: { el: Element; focusVisible: boolean | undefined }[] = [];
    const orig = HTMLElement.prototype.focus;
    HTMLElement.prototype.focus = function (this: HTMLElement, options?: FocusOptions) {
      calls.push({ el: this, focusVisible: options?.focusVisible });
      return orig.call(this, options);
    };
    try {
      const { view } = open(['videos'], '/');
      expect(await screen.findByRole('heading', { level: 1, name: 'Library' })).toBeInTheDocument();
      await view.router.navigate('/bids');
      const first = await screen.findByRole('heading', { level: 1, name: SECTION_DENIED_TITLE });
      await waitFor(() => expect(first).toHaveFocus());
      expect(calls).toContainEqual({ el: first, focusVisible: true });
      await view.router.navigate('/screenings');
      const second = await screen.findByRole('heading', { level: 1, name: SECTION_DENIED_TITLE });
      expect(screen.getByRole('navigation', { name: 'Primary' })).toBeInTheDocument();
      await waitFor(() => expect(second).toHaveFocus());
      expect(calls).toContainEqual({ el: second, focusVisible: true });
      view.unmount();
    } finally {
      HTMLElement.prototype.focus = orig;
    }
  });

  it('denies a section that is only a prefix of one the holder has', async () => {
    // `bid` is a prefix of `bid.qualify`. Substring inclusion grants it. Exact membership does not.
    const held = ['bid.qualify'];
    expect(held.join(',').includes('bid')).toBe(true);
    expect(held.includes('bid')).toBe(false);
    await expectNotFound(held, '/bids');

    // The same function the routes call. `includes` grants a held name that is not a section.
    // `bid.qualify` is a prefix of that longer name, and holding it grants neither.
    const longer = ['bid.qualify.extra'];
    expect(longer.some((name) => name.includes('bid.qualify'))).toBe(true);
    expect(longer.includes('bid.qualify')).toBe(false);
    signIn(longer);
    const { client, unmount } = renderRoutes(createRoutes, ['/']);
    await expect(assertSection(client, 'bid')).rejects.toBeInstanceOf(Response);
    await expect(assertSection(client, 'bid.qualify')).rejects.toBeInstanceOf(Response);
    await expect(assertSection(client, 'bid.qualify.extra')).rejects.toBeInstanceOf(Response);
    unmount();
  });

  it('leaves the library home open so someone without videos reaches their first section', async () => {
    const adminOnly = open(['platform.admin'], '/');
    expect(await screen.findByRole('heading', { name: 'Dashboard' })).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Page not found' })).not.toBeInTheDocument();
    adminOnly.view.unmount();

    const shares = open(['shares'], '/');
    expect(await screen.findByRole('heading', { name: 'My screenings' })).toBeInTheDocument();
    shares.view.unmount();

    const none = open([], '/');
    expect(
      await screen.findByRole('heading', { level: 1, name: 'No access yet' }),
    ).toBeInTheDocument();
    none.view.unmount();
  });

  it('loads a gated staff route normally after a signed-out deep link completes sign-in', async () => {
    let authed = false;
    stubApi({
      '/api/me': () =>
        authed
          ? json({
              user: {
                id: '01A',
                email: 'mia@mantu.com',
                name: 'Mia',
                role: 'member',
                sections: ['videos', 'shares'],
              },
            })
          : json({ error: { code: 'unauthenticated' } }, 401),
      '/api/public/meta': () => json({ privacyContactEmail: 'privacy@mantu.com' }),
      '/api/notifications': () => json({ items: [], nextCursor: null }),
      '/api/library/customers': () => json({ items: [], nextCursor: null, total: 0 }),
    });
    const view = renderRoutes(createRoutes, ['/customers']);
    // Signed-out visit redirects to sign-in without poisoning the /customers route component.
    expect(await screen.findByRole('heading', { name: 'Sign in to Vision' })).toBeInTheDocument();
    // Simulate completing sign-in and navigating back to /customers in the same SPA router.
    authed = true;
    await view.client.invalidateQueries({ queryKey: ['me'] });
    await view.router.navigate('/customers');
    expect(await screen.findByRole('heading', { level: 1, name: 'Customers' })).toBeInTheDocument();
    view.unmount();
  });
});

const NAV_GATED = [...STAFF_NAV, ...BID_NAV, ...KNOWLEDGE_NAV, ...ADMIN_NAV].filter(
  (item) => item.to !== '/',
);

describe('nav routes are route-gated', () => {
  it.each(NAV_GATED.map((item) => [item.to, item.section, item.label] as const))(
    '%s is not found without %s',
    async (path, section, label) => {
      await expectNotFound(
        SECTIONS.filter((item) => item !== section),
        path,
      );
      const { view } = open([section], path);
      expect(await screen.findByRole('heading', { name: label })).toBeInTheDocument();
      expect(screen.queryByRole('heading', { name: 'Page not found' })).not.toBeInTheDocument();
      view.unmount();
    },
  );
});
