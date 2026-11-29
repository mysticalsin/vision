import { composePage, meetingSource, newsSource, storySource } from '@vision/core';
import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { json, renderRoutes, stubApi } from '../../test/helpers';
import DocSharePage from './doc-share';

const page = composePage({
  customer: 'amaris',
  story: storySource(null),
  meeting: meetingSource(null),
  news: newsSource(null),
});

describe('shared landing document', () => {
  beforeEach(() => {
    document.cookie = 'vision_landing_track=; Path=/; Max-Age=0';
    localStorage.clear();
    stubApi({
      '/api/public/d/tok': () =>
        json({
          title: 'The film stays in the room.',
          page: 'amaris',
          passwordRequired: false,
          signIn: 'otp',
        }),
      '/api/public/d/tok/view': () => json({ page, download: true, watermark: null }),
    });
  });

  it('does not link an anonymized share to the named landing page', async () => {
    stubApi({
      '/api/public/d/tok': () =>
        json({
          title: 'The film stays in the room.',
          page: '',
          passwordRequired: false,
          signIn: 'cloudflare-access',
        }),
      '/api/public/d/tok/view': () =>
        json({ error: { code: 'unauthenticated', message: 'Sign in required' } }, 401),
    });
    renderRoutes([{ path: '/d/:token', element: <DocSharePage /> }], ['/d/tok']);
    expect(
      await screen.findByRole('heading', { name: 'The film stays in the room.' }),
    ).toBeVisible();
    expect(screen.queryByRole('link', { name: 'Landing page' })).not.toBeInTheDocument();
  });

  it('links a named share to its landing page', async () => {
    stubApi({
      '/api/public/d/tok': () =>
        json({
          title: 'The film stays in the room.',
          page: 'amaris',
          passwordRequired: false,
          signIn: 'cloudflare-access',
        }),
      '/api/public/d/tok/view': () =>
        json({ error: { code: 'unauthenticated', message: 'Sign in required' } }, 401),
    });
    renderRoutes([{ path: '/d/:token', element: <DocSharePage /> }], ['/d/tok']);
    expect(await screen.findByRole('link', { name: 'Landing page' })).toHaveAttribute(
      'href',
      '/for/amaris',
    );
  });

  it('lets the visitor read the shared document on the page', async () => {
    renderRoutes([{ path: '/d/:token', element: <DocSharePage /> }], ['/d/tok']);
    const region = await screen.findByRole('region', { name: 'Document' });
    expect(within(region).getByRole('heading', { name: 'Anonymized' })).toBeVisible();
    expect(within(region).getByText('No')).toBeVisible();
    expect(within(region).getByText(/mailing finished explainers/)).toBeVisible();
  });

  it('keeps the document files with the document', async () => {
    renderRoutes([{ path: '/d/:token', element: <DocSharePage /> }], ['/d/tok']);
    const region = await screen.findByRole('region', { name: 'Document' });
    expect(within(region).getByRole('link', { name: 'PowerPoint' })).toHaveAttribute(
      'href',
      '/api/public/d/tok/pptx',
    );
    expect(within(region).getByRole('link', { name: 'Word proposal' })).toHaveAttribute(
      'href',
      '/api/public/d/tok/docx',
    );
    expect(within(region).getByRole('link', { name: 'Plain text' })).toHaveAttribute(
      'href',
      '/api/public/d/tok/txt',
    );
  });

  it('shows the pictures and films the file contains', async () => {
    const montu = composePage({
      customer: 'mantu',
      story: storySource(null),
      meeting: meetingSource(null),
      news: newsSource(null),
    });
    expect(montu).not.toBeNull();
    stubApi({
      '/api/public/d/tok': () =>
        json({
          title: 'The film stays in the room.',
          page: 'mantu',
          passwordRequired: false,
          signIn: 'otp',
        }),
      '/api/public/d/tok/view': () => json({ page: montu, download: true, watermark: null }),
    });
    renderRoutes([{ path: '/d/:token', element: <DocSharePage /> }], ['/d/tok']);
    const region = await screen.findByRole('region', { name: 'Document' });
    const picture = region.querySelector('img');
    const film = region.querySelector('video');
    expect(picture).not.toBeNull();
    expect(picture).toHaveAttribute('src', '/brand/symbol-white.png');
    expect(film).not.toBeNull();
    expect(film).toHaveAttribute('src', '/landings/mantu.mp4');
  });

  it('drops the previous share before the next link loads', async () => {
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const next = composePage({
      customer: 'mantu',
      story: storySource(null),
      meeting: meetingSource(null),
      news: newsSource(null),
    });
    stubApi({
      '/api/public/d/tok': () =>
        json({
          title: 'The film stays in the room.',
          page: 'amaris',
          passwordRequired: false,
          signIn: 'otp',
        }),
      '/api/public/d/tok/view': () => json({ page, download: false, watermark: 'ada@example.com' }),
      '/api/public/d/next': () =>
        gate.then(() =>
          json({
            title: 'The next room.',
            page: 'mantu',
            passwordRequired: false,
            signIn: 'otp',
          }),
        ),
      '/api/public/d/next/view': () =>
        gate.then(() => json({ page: next, download: false, watermark: null })),
    });
    const { router } = renderRoutes([{ path: '/d/:token', element: <DocSharePage /> }], ['/d/tok']);
    expect(await screen.findByText('Watermark ada@example.com')).toBeVisible();
    await router.navigate('/d/next');
    await screen.findByText('Loading');
    expect(screen.queryByText('Watermark ada@example.com')).not.toBeInTheDocument();
    expect(screen.queryByText(/mailing finished explainers/)).not.toBeInTheDocument();
    release();
    expect(
      await screen.findByRole('heading', {
        level: 1,
        name: 'Watch the operations review before the bid.',
      }),
    ).toBeVisible();
    expect(screen.queryByText('Watermark ada@example.com')).not.toBeInTheDocument();
  });

  it('keeps the document files inside the page the tracking sheet clears', async () => {
    renderRoutes([{ path: '/d/:token', element: <DocSharePage /> }], ['/d/tok']);
    const link = await screen.findByRole('link', { name: 'PowerPoint' });
    const sheet = document.querySelector('.story-page');
    expect(sheet).not.toBeNull();
    expect(sheet).toHaveAttribute('data-sheet', 'open');
    expect(sheet).toContainElement(link);
    expect(screen.getByRole('link', { name: 'Word proposal' })).toHaveAttribute(
      'href',
      '/api/public/d/tok/docx',
    );
    expect(screen.getByRole('link', { name: 'Plain text' })).toHaveAttribute(
      'href',
      '/api/public/d/tok/txt',
    );
  });

  it('sends a new code when the email changes', async () => {
    const user = userEvent.setup();
    const calls: { path: string; body: string }[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const path = String(input).split('?')[0] ?? '';
        const method = init?.method ?? 'GET';
        if (method !== 'GET') calls.push({ path, body: String(init?.body ?? '') });
        if (path === '/api/public/d/tok' && method === 'GET') {
          return json({
            title: 'The film stays in the room.',
            page: 'amaris',
            passwordRequired: false,
            signIn: 'otp',
          });
        }
        if (path === '/api/public/d/tok/view') {
          return json({ error: { code: 'unauthenticated', message: 'Sign in required' } }, 401);
        }
        if (path === '/api/public/d/tok/otp/request') return json({ ok: true }, 202);
        if (path === '/api/public/d/tok/otp/verify') {
          return json(
            { error: { code: 'validation', message: 'That code is invalid or expired' } },
            400,
          );
        }
        return json({ error: { code: 'not_found', message: 'Not found' } }, 404);
      }),
    );
    renderRoutes([{ path: '/d/:token', element: <DocSharePage /> }], ['/d/tok']);
    const email = await screen.findByLabelText('Email');
    await user.type(email, 'ada@example.com');
    await user.click(screen.getByRole('button', { name: 'Send a code' }));
    expect(await screen.findByLabelText('Code')).toBeVisible();
    await user.clear(email);
    await user.type(email, 'bea@example.com');
    await user.click(screen.getByRole('button', { name: 'Send a code' }));
    const requests = calls.filter((call) => call.path.endsWith('/otp/request'));
    expect(requests.map((call) => call.body)).toEqual([
      JSON.stringify({ email: 'ada@example.com' }),
      JSON.stringify({ email: 'bea@example.com' }),
    ]);
    expect(calls.some((call) => call.path.endsWith('/otp/verify'))).toBe(false);
  });

  it('sends another code to the same email', async () => {
    const user = userEvent.setup();
    const calls: { path: string; body: string }[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const path = String(input).split('?')[0] ?? '';
        const method = init?.method ?? 'GET';
        if (method !== 'GET') calls.push({ path, body: String(init?.body ?? '') });
        if (path === '/api/public/d/tok' && method === 'GET') {
          return json({
            title: 'The film stays in the room.',
            page: 'amaris',
            passwordRequired: false,
            signIn: 'otp',
          });
        }
        if (path === '/api/public/d/tok/view') {
          return json({ error: { code: 'unauthenticated', message: 'Sign in required' } }, 401);
        }
        if (path === '/api/public/d/tok/otp/request') return json({ ok: true }, 202);
        if (path === '/api/public/d/tok/otp/verify') {
          return json(
            { error: { code: 'validation', message: 'That code is invalid or expired' } },
            400,
          );
        }
        return json({ error: { code: 'not_found', message: 'Not found' } }, 404);
      }),
    );
    renderRoutes([{ path: '/d/:token', element: <DocSharePage /> }], ['/d/tok']);
    await user.type(await screen.findByLabelText('Email'), 'ada@example.com');
    await user.click(screen.getByRole('button', { name: 'Send a code' }));
    const code = await screen.findByLabelText('Code');
    await user.type(code, '123456');
    await user.click(screen.getByRole('button', { name: 'Send a new code' }));
    expect(code).toHaveValue('');
    const requests = calls.filter((call) => call.path.endsWith('/otp/request'));
    expect(requests.map((call) => call.body)).toEqual([
      JSON.stringify({ email: 'ada@example.com' }),
      JSON.stringify({ email: 'ada@example.com' }),
    ]);
    expect(calls.some((call) => call.path.endsWith('/otp/verify'))).toBe(false);
  });

  it('does not send a second code while the first is still going', async () => {
    const user = userEvent.setup();
    let requests = 0;
    let release: (value: Response) => void = () => {};
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const path = String(input).split('?')[0] ?? '';
        const method = init?.method ?? 'GET';
        if (path === '/api/public/d/tok' && method === 'GET') {
          return json({
            title: 'The film stays in the room.',
            page: 'amaris',
            passwordRequired: false,
            signIn: 'otp',
          });
        }
        if (path === '/api/public/d/tok/view') {
          return json({ error: { code: 'unauthenticated', message: 'Sign in required' } }, 401);
        }
        if (path === '/api/public/d/tok/otp/request') {
          requests += 1;
          return new Promise<Response>((resolve) => {
            release = resolve;
          });
        }
        return json({ error: { code: 'not_found', message: 'Not found' } }, 404);
      }),
    );
    renderRoutes([{ path: '/d/:token', element: <DocSharePage /> }], ['/d/tok']);
    await user.type(await screen.findByLabelText('Email'), 'ada@example.com');
    const send = screen.getByRole('button', { name: 'Send a code' });
    await user.click(send);
    if (!send.hasAttribute('disabled')) await user.click(send);
    expect(requests).toBe(1);
    expect(send).toBeDisabled();
    release(json({ ok: true }, 202));
    expect(await screen.findByLabelText('Code')).toBeVisible();
  });

  it('does not send a second password while the first is still going', async () => {
    const user = userEvent.setup();
    let requests = 0;
    let release: (value: Response) => void = () => {};
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const path = String(input).split('?')[0] ?? '';
        const method = init?.method ?? 'GET';
        if (path === '/api/public/d/tok' && method === 'GET') {
          return json({
            title: 'The film stays in the room.',
            page: 'amaris',
            passwordRequired: true,
            signIn: 'otp',
          });
        }
        if (path === '/api/public/d/tok/view') {
          return json({ error: { code: 'forbidden', message: 'Password required' } }, 403);
        }
        if (path === '/api/public/d/tok/password' && method === 'POST') {
          requests += 1;
          return new Promise<Response>((resolve) => {
            release = resolve;
          });
        }
        return json({ error: { code: 'not_found', message: 'Not found' } }, 404);
      }),
    );
    renderRoutes([{ path: '/d/:token', element: <DocSharePage /> }], ['/d/tok']);
    await user.type(await screen.findByLabelText('Password'), 'correct horse');
    const open = screen.getByRole('button', { name: 'Open' });
    await user.click(open);
    if (!open.hasAttribute('disabled')) await user.click(open);
    expect(requests).toBe(1);
    expect(open).toBeDisabled();
    release(json({ ok: true }));
  });

  it('clears a wrong password when the visitor changes it', async () => {
    const user = userEvent.setup();
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const path = String(input).split('?')[0] ?? '';
        const method = init?.method ?? 'GET';
        if (path === '/api/public/d/tok' && method === 'GET') {
          return json({
            title: 'The film stays in the room.',
            page: 'amaris',
            passwordRequired: true,
            signIn: 'otp',
          });
        }
        if (path === '/api/public/d/tok/view') {
          return json({ error: { code: 'forbidden', message: 'Password required' } }, 403);
        }
        if (path === '/api/public/d/tok/password' && method === 'POST') {
          return json(
            { error: { code: 'validation', message: 'That password is not right' } },
            400,
          );
        }
        return json({ error: { code: 'not_found', message: 'Not found' } }, 404);
      }),
    );
    renderRoutes([{ path: '/d/:token', element: <DocSharePage /> }], ['/d/tok']);
    const password = await screen.findByLabelText('Password');
    await user.type(password, 'wrong horse');
    await user.click(screen.getByRole('button', { name: 'Open' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('That password is not right');
    expect(password).toHaveAttribute('aria-invalid', 'true');
    expect(password).toHaveAttribute('aria-describedby', 'doc-password-error');
    await user.type(password, 'x');
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(password).not.toHaveAttribute('aria-invalid', 'true');
  });

  it('does not check a second code while the first is still going', async () => {
    const user = userEvent.setup();
    let verifies = 0;
    let release: (value: Response) => void = () => {};
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const path = String(input).split('?')[0] ?? '';
        const method = init?.method ?? 'GET';
        if (path === '/api/public/d/tok' && method === 'GET') {
          return json({
            title: 'The film stays in the room.',
            page: 'amaris',
            passwordRequired: false,
            signIn: 'otp',
          });
        }
        if (path === '/api/public/d/tok/view') {
          return json({ error: { code: 'unauthenticated', message: 'Sign in required' } }, 401);
        }
        if (path === '/api/public/d/tok/otp/request') return json({ ok: true }, 202);
        if (path === '/api/public/d/tok/otp/verify') {
          verifies += 1;
          return new Promise<Response>((resolve) => {
            release = resolve;
          });
        }
        return json({ error: { code: 'not_found', message: 'Not found' } }, 404);
      }),
    );
    renderRoutes([{ path: '/d/:token', element: <DocSharePage /> }], ['/d/tok']);
    await user.type(await screen.findByLabelText('Email'), 'ada@example.com');
    await user.click(screen.getByRole('button', { name: 'Send a code' }));
    await user.type(await screen.findByLabelText('Code'), '123456');
    const open = screen.getByRole('button', { name: 'Open' });
    await user.click(open);
    if (!open.hasAttribute('disabled')) await user.click(open);
    expect(verifies).toBe(1);
    expect(open).toBeDisabled();
    release(
      json({ error: { code: 'validation', message: 'That code is invalid or expired' } }, 400),
    );
  });

  it('does not send a new code while a code check is still going', async () => {
    const user = userEvent.setup();
    let requests = 0;
    let release: (value: Response) => void = () => {};
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const path = String(input).split('?')[0] ?? '';
        const method = init?.method ?? 'GET';
        if (path === '/api/public/d/tok' && method === 'GET') {
          return json({
            title: 'The film stays in the room.',
            page: 'amaris',
            passwordRequired: false,
            signIn: 'otp',
          });
        }
        if (path === '/api/public/d/tok/view') {
          return json({ error: { code: 'unauthenticated', message: 'Sign in required' } }, 401);
        }
        if (path === '/api/public/d/tok/otp/request') {
          requests += 1;
          return json({ ok: true }, 202);
        }
        if (path === '/api/public/d/tok/otp/verify') {
          return new Promise<Response>((resolve) => {
            release = resolve;
          });
        }
        return json({ error: { code: 'not_found', message: 'Not found' } }, 404);
      }),
    );
    renderRoutes([{ path: '/d/:token', element: <DocSharePage /> }], ['/d/tok']);
    await user.type(await screen.findByLabelText('Email'), 'ada@example.com');
    await user.click(screen.getByRole('button', { name: 'Send a code' }));
    await user.type(await screen.findByLabelText('Code'), '123456');
    await user.click(screen.getByRole('button', { name: 'Open' }));
    const again = screen.getByRole('button', { name: 'Send a new code' });
    if (!again.hasAttribute('disabled')) await user.click(again);
    expect(requests).toBe(1);
    expect(again).toBeDisabled();
    release(
      json({ error: { code: 'validation', message: 'That code is invalid or expired' } }, 400),
    );
  });

  it('does not leave the code step while a code check is still going', async () => {
    const user = userEvent.setup();
    let release: (value: Response) => void = () => {};
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const path = String(input).split('?')[0] ?? '';
        const method = init?.method ?? 'GET';
        if (path === '/api/public/d/tok' && method === 'GET') {
          return json({
            title: 'The film stays in the room.',
            page: 'amaris',
            passwordRequired: false,
            signIn: 'otp',
          });
        }
        if (path === '/api/public/d/tok/view') {
          return json({ error: { code: 'unauthenticated', message: 'Sign in required' } }, 401);
        }
        if (path === '/api/public/d/tok/otp/request') return json({ ok: true }, 202);
        if (path === '/api/public/d/tok/otp/verify') {
          return new Promise<Response>((resolve) => {
            release = resolve;
          });
        }
        return json({ error: { code: 'not_found', message: 'Not found' } }, 404);
      }),
    );
    renderRoutes([{ path: '/d/:token', element: <DocSharePage /> }], ['/d/tok']);
    const email = await screen.findByLabelText('Email');
    await user.type(email, 'ada@example.com');
    await user.click(screen.getByRole('button', { name: 'Send a code' }));
    await user.type(await screen.findByLabelText('Code'), '123456');
    await user.click(screen.getByRole('button', { name: 'Open' }));
    expect(email).toBeDisabled();
    expect(screen.getByLabelText('Code')).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Open' })).toBeDisabled();
    release(
      json({ error: { code: 'validation', message: 'That code is invalid or expired' } }, 400),
    );
    expect(await screen.findByRole('alert')).toHaveTextContent('That code is invalid or expired');
  });

  it('does not open with a code that is not 6 digits', async () => {
    const user = userEvent.setup();
    let verifies = 0;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const path = String(input).split('?')[0] ?? '';
        const method = init?.method ?? 'GET';
        if (path === '/api/public/d/tok' && method === 'GET') {
          return json({
            title: 'The film stays in the room.',
            page: 'amaris',
            passwordRequired: false,
            signIn: 'otp',
          });
        }
        if (path === '/api/public/d/tok/view') {
          return json({ error: { code: 'unauthenticated', message: 'Sign in required' } }, 401);
        }
        if (path === '/api/public/d/tok/otp/request') return json({ ok: true }, 202);
        if (path === '/api/public/d/tok/otp/verify') {
          verifies += 1;
          return json(
            { error: { code: 'validation', message: 'That code is invalid or expired' } },
            400,
          );
        }
        return json({ error: { code: 'not_found', message: 'Not found' } }, 404);
      }),
    );
    renderRoutes([{ path: '/d/:token', element: <DocSharePage /> }], ['/d/tok']);
    await user.type(await screen.findByLabelText('Email'), 'ada@example.com');
    await user.click(screen.getByRole('button', { name: 'Send a code' }));
    const code = await screen.findByLabelText('Code');
    await user.type(code, '12345');
    await user.click(screen.getByRole('button', { name: 'Open' }));
    expect(verifies).toBe(0);
    expect(screen.getByRole('alert')).toHaveTextContent('Enter the 6-digit code.');
    expect(code).toHaveAttribute('aria-invalid', 'true');
    await user.type(code, '6');
    expect(code).not.toHaveAttribute('aria-invalid', 'true');
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });
});
