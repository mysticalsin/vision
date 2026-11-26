import { cleanup, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { json, renderRoutes } from '../../test/helpers';
import LandingPackPage from './landing-pack';
import LandingPackPrivacy from './landing-pack-privacy';

vi.mock('@/components/player/VisionPlayer', () => ({
  VisionPlayer: () => <div data-testid="pack-video" />,
}));

const VIDEO = '01ARZ3NDEKTSV4RRFFQ69G5FAV';

function published(analytics: boolean | null) {
  return {
    state: 'published',
    slug: 'northwind-intro',
    packId: '01ARZ3NDEKTSV4RRFFQ69G5FAX',
    blocks: [
      { type: 'hero', headline: 'Northwind intro', subhead: 'A short film' },
      { type: 'video', videoId: VIDEO },
      { type: 'cta', label: 'Talk to us', href: 'https://example.com/northwind' },
    ],
    media: { grant: 'g', exp: 1, now: 1, base: '/api/play/g/' },
    consent: { policyVersion: 'landing-view-v1', analytics },
  };
}

function callsOf(fetchMock: ReturnType<typeof vi.fn>) {
  return fetchMock.mock.calls.map(([input, init]) => ({
    path: String(input),
    method: (init as RequestInit | undefined)?.method ?? 'GET',
    body: (init as RequestInit | undefined)?.body
      ? JSON.parse(String((init as RequestInit).body))
      : undefined,
  }));
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('LandingPack page', () => {
  it('does not record a visit until Allow, and a refusal records nothing', async () => {
    const user = userEvent.setup();
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = String(input);
      const method = init?.method ?? 'GET';
      if (method === 'GET' && path === '/api/public/l/northwind-intro')
        return json(published(null));
      if (method === 'POST' && path.endsWith('/consent')) {
        return json({
          analytics: JSON.parse(String(init?.body)).analytics,
          policyVersion: 'landing-view-v1',
        });
      }
      if (method === 'POST' && path.endsWith('/events')) return json({ recorded: true });
      return json({ error: { code: 'not_found', message: 'Not found' } }, 404);
    });
    vi.stubGlobal('fetch', fetchMock);
    renderRoutes([{ path: '/l/:slug', element: <LandingPackPage /> }], ['/l/northwind-intro']);
    expect(await screen.findByRole('heading', { name: 'Northwind intro' })).toBeInTheDocument();
    expect(
      screen.getByText(
        'Nothing is recorded until you allow it. We keep the email address you give and the time you opened this page. We do not record how long you watch.',
      ),
    ).toBeInTheDocument();
    expect(screen.getByTestId('pack-video')).toBeInTheDocument();
    expect(callsOf(fetchMock).some((call) => call.path.endsWith('/events'))).toBe(false);

    await user.click(screen.getByRole('button', { name: "Don't allow" }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Enter an email address.');
    expect(callsOf(fetchMock).some((call) => call.method === 'POST')).toBe(false);

    await user.type(screen.getByLabelText('Email address'), 'ada@example.com');
    await user.click(screen.getByRole('button', { name: "Don't allow" }));
    expect(await screen.findByRole('status')).toHaveTextContent('This visit was not recorded.');
    const posts = callsOf(fetchMock).filter((call) => call.method === 'POST');
    expect(posts).toEqual([
      {
        path: '/api/public/l/northwind-intro/consent',
        method: 'POST',
        body: { email: 'ada@example.com', analytics: false, policyVersion: 'landing-view-v1' },
      },
    ]);
  });

  it('records a visit after Allow and shows an error without claiming it was recorded', async () => {
    const user = userEvent.setup();
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = String(input);
      const method = init?.method ?? 'GET';
      if (method === 'GET') return json(published(null));
      if (path.endsWith('/consent'))
        return json({ analytics: true, policyVersion: 'landing-view-v1' });
      if (path.endsWith('/events')) {
        return json(
          { error: { code: 'unavailable', message: 'This visit was not recorded.' } },
          503,
        );
      }
      return json({ error: { code: 'not_found', message: 'Not found' } }, 404);
    });
    vi.stubGlobal('fetch', fetchMock);
    renderRoutes([{ path: '/l/:slug', element: <LandingPackPage /> }], ['/l/northwind-intro']);
    await screen.findByRole('heading', { name: 'Northwind intro' });
    await user.type(screen.getByLabelText('Email address'), 'ada@example.com');
    await user.click(screen.getByRole('button', { name: 'Allow' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('This visit was not recorded.');
    expect(screen.queryByText('This visit was recorded.')).not.toBeInTheDocument();
    const posts = callsOf(fetchMock).filter((call) => call.method === 'POST');
    expect(posts.map((call) => call.path)).toEqual([
      '/api/public/l/northwind-intro/consent',
      '/api/public/l/northwind-intro/events',
    ]);
    expect(posts[1]?.body).toEqual({ type: 'view' });
  });

  it('shows an empty missing page and an unavailable page without a record control', async () => {
    const fetchMock = vi.fn(async () =>
      json({ error: { code: 'not_found', message: 'Not found' } }, 404),
    );
    vi.stubGlobal('fetch', fetchMock);
    const missing = renderRoutes(
      [{ path: '/l/:slug', element: <LandingPackPage /> }],
      ['/l/missing'],
    );
    expect(
      await screen.findByRole('heading', { name: 'This page is not available' }),
    ).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Allow' })).not.toBeInTheDocument();
    missing.unmount();

    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        json({
          state: 'unavailable',
          slug: 'northwind-intro',
          message: 'This page is not available right now.',
        }),
      ),
    );
    renderRoutes([{ path: '/l/:slug', element: <LandingPackPage /> }], ['/l/northwind-intro']);
    expect(
      await screen.findByRole('heading', { name: 'This page is not available right now' }),
    ).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Allow' })).not.toBeInTheDocument();
    expect(screen.queryByTestId('pack-video')).not.toBeInTheDocument();
  });

  it('says the address cannot be used and does not send it', async () => {
    const user = userEvent.setup();
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = String(input);
      const method = init?.method ?? 'GET';
      if (method === 'GET' && path === '/api/public/l/northwind-intro')
        return json(published(null));
      return json({ error: { code: 'validation', message: 'Invalid request body' } }, 400);
    });
    vi.stubGlobal('fetch', fetchMock);
    renderRoutes([{ path: '/l/:slug', element: <LandingPackPage /> }], ['/l/northwind-intro']);
    await screen.findByRole('heading', { name: 'Northwind intro' });
    const field = screen.getByLabelText('Email address');
    await user.type(field, 'not-an-email');
    await user.click(screen.getByRole('button', { name: "Don't allow" }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Enter a valid email address.');
    expect(screen.queryByText('Invalid request body')).not.toBeInTheDocument();
    expect(field).toHaveAttribute('aria-invalid', 'true');

    await user.clear(field);
    await user.type(field, 'a@b');
    await user.click(screen.getByRole('button', { name: 'Allow' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Enter a valid email address.');
    expect(callsOf(fetchMock).some((call) => call.method === 'POST')).toBe(false);
  });

  it('records on load when the choice is already allow, and not when it is a refusal', async () => {
    const allowed = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const method = init?.method ?? 'GET';
      if (method === 'GET') return json(published(true));
      return json({ recorded: true });
    });
    vi.stubGlobal('fetch', allowed);
    const view = renderRoutes(
      [{ path: '/l/:slug', element: <LandingPackPage /> }],
      ['/l/northwind-intro'],
    );
    expect(await screen.findByText('This visit was recorded.')).toBeInTheDocument();
    await waitFor(() => {
      expect(callsOf(allowed).some((call) => call.path.endsWith('/events'))).toBe(true);
    });
    view.unmount();

    const refused = vi.fn(async () => json(published(false)));
    vi.stubGlobal('fetch', refused);
    renderRoutes([{ path: '/l/:slug', element: <LandingPackPage /> }], ['/l/northwind-intro']);
    expect(await screen.findByText('This visit was not recorded.')).toBeInTheDocument();
    expect(callsOf(refused).some((call) => String(call.method) === 'POST')).toBe(false);
  });
});

describe('LandingPack privacy notice', () => {
  it('uses the landing cookie and does not name a hosting company', () => {
    renderRoutes(
      [{ path: '/l/:slug/privacy', element: <LandingPackPrivacy /> }],
      ['/l/northwind-intro/privacy'],
    );
    const text = document.body.textContent ?? '';
    expect(text).toContain('__Host-vision_landing');
    expect(text.toLowerCase()).not.toContain('cloudflare');
    expect(text).toContain('We do not record how long you watch');
  });
});
