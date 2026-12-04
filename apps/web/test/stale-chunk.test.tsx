import { existsSync, readFileSync } from 'node:fs';
import { screen, waitFor } from '@testing-library/react';
import { RouterProvider, createMemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createQueryClient } from '@/lib/query';
import RouteError from '@/routes/route-error';
import { createAppRouter, createRoutes } from '@/router';
import { json, renderRoutes, renderWithProviders, stubApi } from './helpers';

function installLocation(href: string) {
  const url = new URL(href);
  const location = {
    href: url.toString(),
    pathname: url.pathname,
    search: url.search,
    hash: url.hash,
    origin: url.origin,
    replace: (next: string) => {
      const updated = new URL(next, url.origin);
      location.href = updated.toString();
      location.pathname = updated.pathname;
      location.search = updated.search;
      location.hash = updated.hash;
    },
  };
  const replace = vi.fn(location.replace);
  location.replace = replace;
  vi.stubGlobal('location', location);
  return replace;
}

function renderChunkFailure(path: string, message: string) {
  const router = createMemoryRouter(
    [
      {
        path: '/s/:token',
        lazy: async () => {
          throw new TypeError(message);
        },
        errorElement: <RouteError />,
      },
      {
        path: '/library',
        lazy: async () => {
          throw new TypeError(message);
        },
        errorElement: <RouteError />,
      },
    ],
    { initialEntries: [path] },
  );
  return renderWithProviders(<RouterProvider router={router} />);
}

const CHUNK_MESSAGES = [
  'Failed to fetch dynamically imported module',
  'error loading dynamically imported module',
  'Importing a module script failed.',
  'Expected a JavaScript-or-Wasm module script but the server responded with a MIME type of "text/html".',
];

describe('stale chunk reload', () => {
  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it.each(CHUNK_MESSAGES)(
    'reloads a buyer route once for %s and stores nothing',
    async (message) => {
      const setItem = vi.spyOn(Storage.prototype, 'setItem');
      const replace = installLocation('http://localhost/s/tok');
      renderChunkFailure('/s/tok', message);
      await waitFor(() => expect(replace).toHaveBeenCalledWith('/s/tok?r=1'));
      expect(replace).toHaveBeenCalledTimes(1);
      expect(screen.queryByRole('heading', { name: 'This page could not load' })).toBeNull();
      expect(setItem).not.toHaveBeenCalled();
      expect(localStorage.length).toBe(0);
      expect(sessionStorage.length).toBe(0);
    },
  );

  it('shows the existing error when the reloaded buyer page fails again', async () => {
    const setItem = vi.spyOn(Storage.prototype, 'setItem');
    const replace = installLocation('http://localhost/s/tok?r=1');
    renderChunkFailure('/s/tok', 'Failed to fetch dynamically imported module');
    expect(await screen.findByRole('heading', { name: 'This page could not load' })).toBeVisible();
    expect(replace).not.toHaveBeenCalled();
    expect(setItem).not.toHaveBeenCalled();
  });

  it('uses the same address marker on a staff route', async () => {
    const replace = installLocation('http://localhost/library');
    renderChunkFailure('/library', 'Failed to fetch dynamically imported module');
    await waitFor(() => expect(replace).toHaveBeenCalledWith('/library?r=1'));
    expect(screen.queryByRole('heading', { name: 'This page could not load' })).toBeNull();
  });

  it('reloads once when the preloader reports a missing script', async () => {
    const replace = installLocation('http://localhost/library');
    createAppRouter(createQueryClient());
    window.dispatchEvent(new Event('vite:preloadError'));
    await waitFor(() => expect(replace).toHaveBeenCalledWith('/library?r=1'));
    window.dispatchEvent(new Event('vite:preloadError'));
    expect(replace).toHaveBeenCalledTimes(1);
  });

  it('cancels a pending reload when the document starts navigating away', async () => {
    const replace = installLocation('http://localhost/admin/upload');
    createAppRouter(createQueryClient());
    window.dispatchEvent(new Event('vite:preloadError'));
    window.dispatchEvent(new Event('beforeunload'));
    await new Promise((resolve) => setTimeout(resolve, 150));
    expect(replace).not.toHaveBeenCalled();
    window.dispatchEvent(new Event('pageshow'));
  });

  it('drops the marker after the page loads and still stores nothing', async () => {
    const local = window.localStorage;
    const session = window.sessionStorage;
    window.history.replaceState(null, '', '/s/abc123?r=1');
    stubApi({
      '/api/me': () => json({ error: { code: 'unauthenticated' } }, 401),
      '/api/public/s/abc123': () =>
        json({
          state: 'active',
          sender: { name: 'Sam Staff' },
          title: 'Northwind',
          message: null,
          itemCount: 1,
          expiresAt: null,
        }),
      '/api/public/s/abc123/reel': () => json({ error: { code: 'unauthenticated' } }, 401),
      '/api/public/meta': () => json({ privacyContactEmail: 'privacy@mantu.com' }),
    });
    renderRoutes(createRoutes, ['/s/abc123?r=1']);
    expect(
      await screen.findByRole('heading', { name: /Sam Staff shared 1 video with you/ }),
    ).toBeInTheDocument();
    expect(new URL(window.location.href).searchParams.has('r')).toBe(false);
    expect(local.length).toBe(0);
    expect(session.length).toBe(0);
    for (const file of ['src/router.tsx', 'src/routes/route-error.tsx', 'src/lib/stale-chunk.ts']) {
      if (!existsSync(file)) continue;
      expect(readFileSync(file, 'utf8'), file).not.toMatch(/localStorage|sessionStorage/);
    }
  });
});
