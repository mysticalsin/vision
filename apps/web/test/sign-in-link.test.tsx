import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createRoutes } from '@/router';
import { json, renderRoutes } from './helpers';

const TOKEN = 'A'.repeat(43);
const realLocation = window.location;
const assign = vi.fn();

function stubLocation() {
  Object.defineProperty(window, 'location', {
    configurable: true,
    value: { ...realLocation, assign },
  });
}

function stubFetch() {
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = String(input).split('?')[0];
    if (path === `/api/auth/link/${TOKEN}` && init?.method === 'POST') {
      return json({
        user: { id: '01ADMIN', email: 'tony@mantu.com', name: 'Tony', role: 'admin', sections: [] },
      });
    }
    if (path === '/api/me') return json({ error: { code: 'unauthenticated' } }, 401);
    if (path === '/api/public/meta') {
      return json({ privacyContactEmail: 'privacy@mantu.com', authProvider: 'otp' });
    }
    return json({ error: { code: 'not_found', message: 'Not found' } }, 404);
  });
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

beforeEach(() => assign.mockReset());
afterEach(() => {
  Object.defineProperty(window, 'location', { configurable: true, value: realLocation });
});

describe('admin sign-in link page', () => {
  it('shows a confirm step and does not redeem the link until the button is pressed', async () => {
    stubLocation();
    const fetchMock = stubFetch();
    renderRoutes(createRoutes, [`/sign-in/link/${TOKEN}`]);

    expect(await screen.findByRole('heading', { name: 'Sign in to Vision' })).toBeInTheDocument();
    expect(screen.getByText(/Opening the email does not use it/i)).toBeInTheDocument();
    expect(document.querySelector('.vx-canvas-page')).toBeInTheDocument();
    const calledLink = fetchMock.mock.calls.some((call) =>
      String(call[0]).includes('/api/auth/link/'),
    );
    expect(calledLink).toBe(false);

    await userEvent.setup().click(screen.getByRole('button', { name: 'Continue and sign in' }));

    const post = fetchMock.mock.calls.find(
      (call) => String(call[0]).split('?')[0] === `/api/auth/link/${TOKEN}`,
    );
    expect(post).toBeDefined();
    const init = post?.[1] as RequestInit;
    expect(init.method).toBe('POST');
    expect(new Headers(init.headers).get('X-Vision-Request')).toBe('1');
    expect(assign).toHaveBeenCalledWith('/');
  });

  it('sends a refused link back to sign-in', async () => {
    stubLocation();
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const path = String(input).split('?')[0];
        if (path === `/api/auth/link/${TOKEN}` && init?.method === 'POST') {
          return json({ error: { code: 'validation', message: 'Invalid or expired code' } }, 400);
        }
        return json({ error: { code: 'not_found' } }, 404);
      }),
    );
    renderRoutes(createRoutes, [`/sign-in/link/${TOKEN}`]);
    await userEvent
      .setup()
      .click(await screen.findByRole('button', { name: 'Continue and sign in' }));
    expect(assign).toHaveBeenCalledWith('/sign-in?link=expired');
  });

  it.each(['/Sign-in/link', '/sign-in/Link'])(
    'does not confirm %s because only the canonical path is this page',
    async (prefix) => {
      stubLocation();
      stubFetch();
      renderRoutes(createRoutes, [`${prefix}/${TOKEN}`]);
      expect(await screen.findByRole('heading', { name: 'Page not found' })).toBeInTheDocument();
      expect(
        screen.queryByRole('button', { name: 'Continue and sign in' }),
      ).not.toBeInTheDocument();
    },
  );

  it('does not redeem a malformed token', async () => {
    stubLocation();
    const fetchMock = stubFetch();
    const { router } = renderRoutes(createRoutes, ['/sign-in/link/short']);
    await waitFor(() => expect(router.state.location.pathname).toBe('/sign-in'));
    expect(router.state.location.search).toBe('?link=expired');
    expect(fetchMock.mock.calls.some((call) => String(call[0]).includes('/api/auth/link/'))).toBe(
      false,
    );
  });
});
