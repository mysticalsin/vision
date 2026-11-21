import { screen, waitFor } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { RequireAdmin, RequireUser } from '@/components/guards';
import { ME_KEY } from '@/lib/query';
import { ADMIN, MEMBER, json, renderRoutes, signedInAs, stubApi } from './helpers';

const routes = [
  { path: '/sign-in', element: <p>Sign-in page</p> },
  {
    element: <RequireUser />,
    children: [
      { path: '/', element: <p>Home</p> },
      { path: '/customers', element: <p>Customers page</p> },
      {
        path: '/admin',
        element: (
          <RequireAdmin>
            <p>Admin area</p>
          </RequireAdmin>
        ),
      },
    ],
  },
];

describe('<RequireUser>', () => {
  it('shows a loading state while the session is checked', () => {
    stubApi({ '/api/me': () => new Promise<Response>(() => {}) });
    renderRoutes(routes, ['/']);
    expect(screen.getByRole('status')).toHaveTextContent('Loading Vision');
  });

  it('renders the page for a signed-in user', async () => {
    stubApi(signedInAs(MEMBER));
    renderRoutes(routes, ['/']);
    expect(await screen.findByText('Home')).toBeInTheDocument();
  });

  it('sends a signed-out visitor to sign-in, remembering where they were going', async () => {
    stubApi({
      '/api/me': () =>
        json({ error: { code: 'unauthenticated', message: 'Sign in required' } }, 401),
    });
    const { router } = renderRoutes(routes, ['/customers?tab=a#top']);
    expect(await screen.findByText('Sign-in page')).toBeInTheDocument();
    expect(router.state.location.pathname).toBe('/sign-in');
    expect(router.state.location.search).toBe(
      `?next=${encodeURIComponent('/customers?tab=a#top')}`,
    );
  });

  it('does not add a next parameter for the home page', async () => {
    stubApi({ '/api/me': () => json({ error: { code: 'unauthenticated' } }, 401) });
    const { router } = renderRoutes(routes, ['/']);
    await screen.findByText('Sign-in page');
    expect(router.state.location.search).toBe('');
  });

  it('shows a retry screen, not sign-in, when the session check itself fails', async () => {
    stubApi({ '/api/me': () => json({ error: { code: 'internal' } }, 500) });
    renderRoutes(routes, ['/']);
    expect(await screen.findByRole('alert')).toHaveTextContent('Vision is not reachable');
    expect(screen.getByRole('button', { name: /Try again/ })).toBeInTheDocument();
    expect(screen.queryByText('Sign-in page')).not.toBeInTheDocument();
  });

  it('signs the user out of the interface when any later request answers 401', async () => {
    stubApi({
      ...signedInAs(MEMBER),
      '/api/library': () => json({ error: { code: 'unauthenticated' } }, 401),
    });
    const { client, router } = renderRoutes(routes, ['/']);
    await screen.findByText('Home');
    await client
      .fetchQuery({
        queryKey: ['library'],
        queryFn: () => import('@/lib/api').then((m) => m.api('/api/library')),
      })
      .catch(() => {});
    await waitFor(() => expect(client.getQueryData(ME_KEY)).toBeNull());
    await waitFor(() => expect(router.state.location.pathname).toBe('/sign-in'));
  });
});

describe('<RequireAdmin>', () => {
  it('gives a member the not-found page instead of the admin area', async () => {
    stubApi(signedInAs(MEMBER));
    renderRoutes(routes, ['/admin']);
    expect(await screen.findByRole('heading', { name: 'This section exists' })).toBeInTheDocument();
    expect(screen.queryByText('Admin area')).not.toBeInTheDocument();
  });

  it('lets an admin in', async () => {
    stubApi(signedInAs(ADMIN));
    renderRoutes(routes, ['/admin']);
    expect(await screen.findByText('Admin area')).toBeInTheDocument();
  });
});
