import { SECTIONS } from '@vision/core';
import { QueryClientProvider, type QueryClient } from '@tanstack/react-query';
import { render } from '@testing-library/react';
import type { ReactElement } from 'react';
import { RouterProvider, createMemoryRouter, type RouteObject } from 'react-router';
import { vi } from 'vitest';
import { createQueryClient } from '@/lib/query';
import { ThemeProvider } from '@/lib/theme';

export const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

export const MEMBER = { id: '01A', email: 'mia@mantu.com', name: 'Mia', role: 'member' as const };
export const ADMIN = { id: '01B', email: 'ada@mantu.com', name: 'Ada', role: 'admin' as const };

export interface AccountStub {
  id: string;
  email: string;
  name: string;
  role: 'admin' | 'member';
  sections?: readonly string[];
  roles?: readonly { id: string; name: string }[];
}

/** Stubs `fetch` with per-path handlers; anything unlisted is a 404 JSON error. */
export function stubApi(handlers: Record<string, () => Response | Promise<Response>>) {
  const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
    const path = String(input).split('?')[0] ?? '';
    const handler = handlers[path];
    return handler ? handler() : json({ error: { code: 'not_found', message: 'Not found' } }, 404);
  });
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

export const signedInAs = (user: AccountStub) => ({
  '/api/me': () =>
    json({
      user: {
        ...user,
        sections: user.sections ?? (user.role === 'admin' ? [...SECTIONS] : ['videos', 'shares']),
      },
    }),
  '/api/notifications': () => json({ items: [], nextCursor: null }),
});

export function renderRoutes(
  routes: RouteObject[] | ((client: QueryClient) => RouteObject[]),
  initialEntries: string[],
) {
  const client = createQueryClient();
  const router = createMemoryRouter(typeof routes === 'function' ? routes(client) : routes, {
    initialEntries,
  });
  const utils = render(
    <ThemeProvider>
      <QueryClientProvider client={client}>
        <RouterProvider router={router} />
      </QueryClientProvider>
    </ThemeProvider>,
  );
  return { router, client, ...utils };
}

export function renderWithProviders(ui: ReactElement) {
  const client = createQueryClient();
  return render(
    <ThemeProvider>
      <QueryClientProvider client={client}>{ui}</QueryClientProvider>
    </ThemeProvider>,
  );
}
