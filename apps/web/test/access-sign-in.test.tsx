import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createRoutes } from '@/router';
import { json, renderRoutes } from './helpers';

const LANDING = {
  state: 'active',
  sender: { name: 'Tony Walteur' },
  title: 'Q4 demo',
  message: null,
  itemCount: 2,
  expiresAt: null,
};

const realLocation = window.location;
const assign = vi.fn();

function stubLocation(search = '') {
  Object.defineProperty(window, 'location', {
    configurable: true,
    value: { ...realLocation, assign, search },
  });
}

function stubApi(authProvider: 'otp' | 'cloudflare-access' | null) {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL) => {
      const path = String(input).split('?')[0];
      if (path === '/api/me') return json({ error: { code: 'unauthenticated' } }, 401);
      if (path === '/api/public/meta') {
        return authProvider === null
          ? json({ error: { code: 'internal' } }, 500)
          : json({ privacyContactEmail: 'privacy@mantu.com', authProvider });
      }
      if (path === '/api/public/s/tok') return json(LANDING);
      if (path === '/api/public/s/tok/reel') {
        return json({ error: { code: 'unauthenticated' } }, 401);
      }
      return json({ error: { code: 'not_found' } }, 404);
    }),
  );
}

const originalMatchMedia = window.matchMedia;

function stubReducedMotion(reduce: boolean) {
  Object.defineProperty(window, 'matchMedia', {
    writable: true,
    configurable: true,
    value: (query: string): MediaQueryList =>
      ({
        matches: reduce && query.includes('prefers-reduced-motion'),
        media: query,
        onchange: null,
        addEventListener: () => {},
        removeEventListener: () => {},
        addListener: () => {},
        removeListener: () => {},
        dispatchEvent: () => false,
      }) as MediaQueryList,
  });
}

beforeEach(() => assign.mockReset());
afterEach(() => {
  Object.defineProperty(window, 'location', { configurable: true, value: realLocation });
  Object.defineProperty(window, 'matchMedia', {
    writable: true,
    configurable: true,
    value: originalMatchMedia,
  });
});

describe('staff sign-in page', () => {
  it('with Cloudflare Access offers one button that goes to /auth/staff and keeps the destination', async () => {
    stubLocation();
    stubApi('cloudflare-access');
    renderRoutes(createRoutes, ['/sign-in?next=%2Fcustomers']);
    const button = await screen.findByRole('button', { name: 'Sign in with email code' });
    expect(
      screen.getByText("We'll email you a 6-digit code to confirm it's you."),
    ).toBeInTheDocument();
    expect(screen.queryByLabelText('Work email')).not.toBeInTheDocument();
    await userEvent.setup().click(button);
    expect(assign).toHaveBeenCalledWith('/auth/staff?next=%2Fcustomers');
  });

  it('never forwards an unsafe next', async () => {
    stubLocation();
    stubApi('cloudflare-access');
    renderRoutes(createRoutes, ['/sign-in?next=%2F%2Fevil.example']);
    await userEvent
      .setup()
      .click(await screen.findByRole('button', { name: 'Sign in with email code' }));
    expect(assign).toHaveBeenCalledWith('/auth/staff?next=%2F');
  });

  it('explains a refusal from /auth/staff', async () => {
    stubLocation();
    stubApi('cloudflare-access');
    renderRoutes(createRoutes, ['/sign-in?error=not_allowed']);
    expect(await screen.findByRole('alert')).toHaveTextContent('cannot use Vision');
  });

  it('keeps the 80ms rise inline when motion is reduced', async () => {
    stubLocation();
    stubApi('otp');
    stubReducedMotion(true);
    renderRoutes(createRoutes, ['/sign-in?link=expired']);
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('expired or was already used');
    const rise = alert.closest('.vx-rise');
    expect(rise).not.toBeNull();
    // The stylesheet, not this element, clears the used delay. The inline value stays.
    expect((rise as HTMLElement).style.animationDelay).toBe('80ms');
  });

  it('keeps the short rise before the sign-in card when motion is allowed', async () => {
    stubLocation();
    stubApi('otp');
    stubReducedMotion(false);
    renderRoutes(createRoutes, ['/sign-in?link=expired']);
    const alert = await screen.findByRole('alert');
    expect((alert.closest('.vx-rise') as HTMLElement).style.animationDelay).toBe('80ms');
  });

  it('keeps the email form for otp', async () => {
    stubLocation();
    stubApi('otp');
    renderRoutes(createRoutes, ['/sign-in']);
    expect(await screen.findByLabelText('Work email')).toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: 'Sign in with email code' }),
    ).not.toBeInTheDocument();
  });

  it('says sign-in is unavailable, not the email form, when the provider cannot be read, and retries', async () => {
    stubLocation();
    stubApi(null);
    renderRoutes(createRoutes, ['/sign-in']);
    expect(await screen.findByRole('alert')).toHaveTextContent('Sign-in unavailable');
    expect(screen.queryByLabelText('Work email')).not.toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: 'Sign in with email code' }),
    ).not.toBeInTheDocument();
    // The endpoint recovers: Retry shows the real sign-in.
    stubApi('cloudflare-access');
    await userEvent.setup().click(screen.getByRole('button', { name: 'Retry' }));
    expect(
      await screen.findByRole('button', { name: 'Sign in with email code' }),
    ).toBeInTheDocument();
  });
});

describe('screening landing', () => {
  it('with Cloudflare Access replaces the email step with "Verify my email"', async () => {
    stubLocation();
    stubApi('cloudflare-access');
    renderRoutes(createRoutes, ['/s/tok']);
    const button = await screen.findByRole('button', { name: 'Verify my email' });
    expect(
      screen.getByText("You'll get a 6-digit code by email to confirm it's you."),
    ).toBeInTheDocument();
    expect(screen.queryByLabelText('Email address')).not.toBeInTheDocument();
    await userEvent.setup().click(button);
    expect(assign).toHaveBeenCalledWith('/auth/s/tok');
  });

  it('says so when the verification came back refused', async () => {
    stubLocation('?error=verify');
    stubApi('cloudflare-access');
    renderRoutes(createRoutes, ['/s/tok?error=verify']);
    expect(await screen.findByRole('alert')).toHaveTextContent('could not verify your email');
  });

  it('says sign-in is unavailable, not the email step, when the provider cannot be read', async () => {
    stubLocation();
    stubApi(null);
    renderRoutes(createRoutes, ['/s/tok']);
    expect(await screen.findByText(/Sign-in unavailable/)).toBeInTheDocument();
    expect(screen.queryByLabelText('Email address')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Retry' })).toBeInTheDocument();
  });

  it('keeps the privacy notice on the unavailable state and shows progress while Retry is in flight', async () => {
    stubLocation();
    let release: (r: Response) => void = () => {};
    let calls = 0;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const path = String(input).split('?')[0];
        if (path === '/api/me') return json({ error: { code: 'unauthenticated' } }, 401);
        if (path === '/api/public/s/tok') return json(LANDING);
        if (path === '/api/public/s/tok/reel')
          return json({ error: { code: 'unauthenticated' } }, 401);
        if (path === '/api/public/meta') {
          calls += 1;
          if (calls === 1) return json({ error: { code: 'internal' } }, 500);
          return new Promise<Response>((resolve) => (release = resolve));
        }
        return json({ error: { code: 'not_found' } }, 404);
      }),
    );
    renderRoutes(createRoutes, ['/s/tok']);
    expect(await screen.findByText(/Sign-in unavailable/)).toBeInTheDocument();
    expect(screen.getByText(/Read the full privacy notice/)).toBeInTheDocument();
    await userEvent.setup().click(screen.getByRole('button', { name: 'Retry' }));
    const busy = await screen.findByRole('button', { name: 'Retrying' });
    expect(busy).toBeDisabled();
    release(json({ privacyContactEmail: 'p@mantu.com', authProvider: 'otp' }));
    expect(await screen.findByLabelText('Email address')).toBeInTheDocument();
  });

  it('keeps the email and code steps for otp', async () => {
    stubLocation();
    stubApi('otp');
    renderRoutes(createRoutes, ['/s/tok']);
    expect(await screen.findByLabelText('Email address')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Verify my email' })).not.toBeInTheDocument();
  });
});
