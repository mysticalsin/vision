import { afterEach, describe, expect, it, vi } from 'vitest';
import { AppError } from '@vision/core';
import { isSignInLinkPage } from '../src/paths.js';
import { csrfHeaders, ORIGIN, signedIn, testApp, testDeps } from './helpers.js';

const CSP =
  "default-src 'self'; script-src 'self'; style-src 'self'; style-src-attr 'unsafe-inline'; img-src 'self' data: blob:; media-src 'self' blob:; worker-src 'self' blob:; font-src 'self'; connect-src 'self'; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'";

const BASE_HEADERS = {
  'content-security-policy': CSP,
  'strict-transport-security': 'max-age=63072000; includeSubDomains',
  'x-content-type-options': 'nosniff',
  'x-frame-options': 'DENY',
  'cross-origin-opener-policy': 'same-origin',
  'permissions-policy': 'camera=(), microphone=(), geolocation=(), payment=(), usb=()',
};

function expectSecurityHeaders(res: Response, referrerPolicy = 'strict-origin-when-cross-origin') {
  for (const [name, value] of Object.entries(BASE_HEADERS)) {
    expect(res.headers.get(name), name).toBe(value);
  }
  expect(res.headers.get('referrer-policy')).toBe(referrerPolicy);
}

function appWithRoutes() {
  const app = testApp();
  app.get('/api/ok', (c) => c.json({ ok: true }));
  app.post('/api/ok', (c) => c.json({ posted: true }));
  app.get('/api/forbidden', () => {
    throw new AppError('forbidden', 'nope', { reason: 'test' });
  });
  app.get('/api/boom', () => {
    throw new Error('secret internal detail');
  });
  app.get('/api/ip', (c) => c.json({ ip: c.var.ipPrefix }));
  return app;
}

afterEach(() => vi.restoreAllMocks());

/** The production directive, copied and loosened. The live header is not changed. */
const LOOSENED_STYLE_SRC =
  "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; style-src-attr 'unsafe-inline'";

function styleSrcDirective(csp: string): string | undefined {
  return csp
    .split(';')
    .map((part) => part.trim())
    .find((part) => part.startsWith('style-src '));
}

describe('production style policy', () => {
  it('rejects a deliberately loosened style-src copy', () => {
    expect(styleSrcDirective(LOOSENED_STYLE_SRC)).not.toBe("style-src 'self'");
  });

  it("pins style-src to 'self'", async () => {
    const res = await testApp().request(`${ORIGIN}/`);
    const csp = res.headers.get('content-security-policy') ?? '';
    expect(styleSrcDirective(csp)).toBe("style-src 'self'");
  });
});

describe('script policy by page', () => {
  it('allows wasm compile on the knowledge shell and not on a public share page', async () => {
    const app = testApp();
    const knowledge = await app.request(`${ORIGIN}/knowledge`);
    const bids = await app.request(`${ORIGIN}/bids`);
    const worker = await app.request(`${ORIGIN}/assets/tesseract/worker.min.js`);
    const share = await app.request(`${ORIGIN}/s/abc`);
    const bundle = await app.request(`${ORIGIN}/assets/app.js`);
    for (const res of [knowledge, bids, worker]) {
      expect(res.headers.get('content-security-policy')).toContain("'wasm-unsafe-eval'");
    }
    for (const res of [share, bundle]) {
      expect(res.headers.get('content-security-policy')).not.toContain('wasm-unsafe-eval');
      expect(res.headers.get('content-security-policy')).toContain("script-src 'self'");
    }
  });

  it('adds the R2 direct-upload origin to connect-src on app/admin paths only, never on public paths', async () => {
    const r2Origin = 'https://acc123.eu.r2.cloudflarestorage.com';
    const deps = testDeps();
    deps.directUpload = {
      origin: r2Origin,
      signUploadPart: async () => `${r2Origin}/signed`,
    };
    const app = testApp(deps);

    for (const path of ['/', '/admin', '/api/admin/uploads']) {
      const res = await app.request(`${ORIGIN}${path}`);
      expect(res.headers.get('content-security-policy'), path).toContain(
        `connect-src 'self' ${r2Origin};`,
      );
    }

    for (const path of [
      '/s/abc',
      '/p/abc',
      '/for/abc',
      '/d/abc',
      '/auth/s/abc',
      '/api/public/videos',
    ]) {
      const res = await app.request(`${ORIGIN}${path}`);
      const csp = res.headers.get('content-security-policy') ?? '';
      expect(csp, path).toContain("connect-src 'self';");
      expect(csp, path).not.toContain(r2Origin);
    }
  });
});

describe('security headers', () => {
  it('are set on success, not-found, CSRF-rejected and error responses', async () => {
    const app = appWithRoutes();
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const responses = [
      await app.request(`${ORIGIN}/api/ok`),
      await app.request(`${ORIGIN}/api/missing`),
      await app.request(`${ORIGIN}/not-an-api-path`),
      await app.request(`${ORIGIN}/api/ok`, { method: 'POST' }),
      await app.request(`${ORIGIN}/api/forbidden`),
      await app.request(`${ORIGIN}/api/boom`),
    ];
    expect(responses.map((r) => r.status)).toEqual([200, 404, 404, 403, 403, 500]);
    for (const res of responses) expectSecurityHeaders(res);
  });

  it.each([
    '/s/abc',
    '/d/abc',
    '/d',
    '/api/public/x',
    '/s',
    '/api/public',
    '/assets/index-abc.css',
    '/sign-in/link',
    `/sign-in/link/${'A'.repeat(43)}`,
    `/api/auth/link/${'A'.repeat(43)}`,
  ])('sends Referrer-Policy: no-referrer on %s', async (path) => {
    const res = await testApp().request(`${ORIGIN}${path}`);
    expectSecurityHeaders(res, 'no-referrer');
  });

  it.each([
    '/',
    '/library',
    '/sign-in',
    '/sign-in/linker',
    '/api/ok',
    '/api/auth/linker',
    '/sample/abc',
    '/api/publicity',
    '/assetsx',
    '/draft',
  ])('keeps the default Referrer-Policy on %s', async (path) => {
    const res = await appWithRoutes().request(`${ORIGIN}${path}`);
    expect(res.headers.get('referrer-policy')).toBe('strict-origin-when-cross-origin');
  });
});

describe('security headers cannot be overridden downstream', () => {
  const HOSTILE = {
    'Content-Security-Policy': "script-src 'unsafe-inline'",
    'Referrer-Policy': 'unsafe-url',
    'Strict-Transport-Security': 'max-age=0',
    'X-Frame-Options': 'ALLOWALL',
  };

  it('beats a handler that sets conflicting headers, including no-referrer on /s/*', async () => {
    const app = testApp();
    app.get('/api/hostile', (c) => c.json({}, 200, HOSTILE));
    app.get('/s/hostile', (c) => c.text('page', 200, HOSTILE));
    expectSecurityHeaders(await app.request(`${ORIGIN}/api/hostile`));
    expectSecurityHeaders(await app.request(`${ORIGIN}/s/hostile`), 'no-referrer');
  });

  it('beats an assets response that sets conflicting headers, including no-referrer on /s/*', async () => {
    const assets = async () => new Response('asset', { headers: HOSTILE });
    const app = testApp({}, { assets });
    expectSecurityHeaders(await app.request(`${ORIGIN}/library`));
    expectSecurityHeaders(await app.request(`${ORIGIN}/s/some-token`), 'no-referrer');
  });

  it('beats the headers of an error response', async () => {
    const app = testApp();
    app.get('/api/hostile-error', () => {
      throw new AppError('forbidden', 'nope');
    });
    app.onError((_err, c) => c.json({ error: { code: 'forbidden' } }, 403, HOSTILE));
    expectSecurityHeaders(await app.request(`${ORIGIN}/api/hostile-error`));
  });

  it('preserves every Set-Cookie header', async () => {
    const app = testApp();
    app.get('/api/cookies', (c) => {
      c.header('Set-Cookie', 'a=1; HttpOnly; Secure', { append: true });
      c.header('Set-Cookie', 'b=2; HttpOnly; Secure', { append: true });
      return c.json({});
    });
    const assets = async () => {
      const headers = new Headers();
      headers.append('Set-Cookie', 'c=3');
      headers.append('Set-Cookie', 'd=4');
      return new Response('asset', { headers });
    };
    const viaHandler = await app.request(`${ORIGIN}/api/cookies`);
    expect(viaHandler.headers.getSetCookie()).toEqual([
      'a=1; HttpOnly; Secure',
      'b=2; HttpOnly; Secure',
    ]);
    expectSecurityHeaders(viaHandler);
    const viaAssets = await testApp({}, { assets }).request(`${ORIGIN}/x`);
    expect(viaAssets.headers.getSetCookie()).toEqual(['c=3', 'd=4']);
  });
});

describe('CSRF protection', () => {
  const post = (path: string, headers: Record<string, string>) =>
    appWithRoutes().request(`${ORIGIN}${path}`, { method: 'POST', headers });

  it('rejects a state-changing request without X-Vision-Request', async () => {
    const res = await post('/api/auth/signout', { Origin: ORIGIN });
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({
      error: { code: 'forbidden', message: expect.any(String) },
    });
  });

  it('rejects a wrong X-Vision-Request value', async () => {
    expect(
      (await post('/api/auth/signout', { 'X-Vision-Request': '0', Origin: ORIGIN })).status,
    ).toBe(403);
  });

  it('rejects a cross-origin Origin', async () => {
    const res = await post('/api/auth/signout', {
      'X-Vision-Request': '1',
      Origin: 'https://evil.example',
    });
    expect(res.status).toBe(403);
  });

  it.each([
    'null',
    'https://vision.test.evil.example',
    'http://vision.test',
    'https://vision.test:8443',
  ])('rejects Origin %s', async (origin) => {
    expect(
      (await post('/api/auth/signout', { 'X-Vision-Request': '1', Origin: origin })).status,
    ).toBe(403);
  });

  it('rejects a missing Origin', async () => {
    expect((await post('/api/auth/signout', { 'X-Vision-Request': '1' })).status).toBe(403);
  });

  it.each(['POST', 'PUT', 'PATCH', 'DELETE'])(
    'guards %s even when no route exists',
    async (method) => {
      const res = await appWithRoutes().request(`${ORIGIN}/api/anything`, { method });
      expect(res.status).toBe(403);
    },
  );

  it('cannot be bypassed with a percent-encoded path', async () => {
    const res = await appWithRoutes().request(`${ORIGIN}/%61pi/ok`, { method: 'POST' });
    expect(res.status).toBe(403);
  });

  it('lets a same-origin request with the header through to routing', async () => {
    const res = await appWithRoutes().request(`${ORIGIN}/api/ok`, {
      method: 'POST',
      headers: csrfHeaders,
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ posted: true });
  });

  it('falls through to the JSON 404 once the gate passes on an unknown route', async () => {
    const res = await post('/api/no-such-route', csrfHeaders);
    expect(res.status).toBe(404);
  });

  it.each(['GET', 'HEAD', 'OPTIONS'])('does not require the header for %s', async (method) => {
    const res = await appWithRoutes().request(`${ORIGIN}/api/ok`, { method });
    expect(res.status).not.toBe(403);
  });

  it('exempts /internal/* (machine-to-machine, authenticated by token)', async () => {
    const res = await appWithRoutes().request(`${ORIGIN}/internal/anything`, { method: 'POST' });
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: { code: 'not_found', message: expect.any(String) } });
  });
});

describe('error handling', () => {
  it('returns a JSON 404 for an unknown /api route', async () => {
    const res = await appWithRoutes().request(`${ORIGIN}/api/x`);
    expect(res.status).toBe(404);
    expect(res.headers.get('content-type')).toContain('application/json');
    const body = (await res.json()) as { error: { code: string } };
    expect(body.error.code).toBe('not_found');
  });

  it('maps a thrown AppError to its status without a stack', async () => {
    const res = await appWithRoutes().request(`${ORIGIN}/api/forbidden`);
    expect(res.status).toBe(403);
    const text = await res.text();
    expect(JSON.parse(text)).toEqual({
      error: { code: 'forbidden', message: 'nope', details: { reason: 'test' } },
    });
    expect(text).not.toMatch(/stack|\sat\s|\.ts/);
  });

  it('turns an unexpected error into an opaque 500 and logs it server-side', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    const res = await appWithRoutes().request(`${ORIGIN}/api/boom`);
    expect(res.status).toBe(500);
    const text = await res.text();
    expect(JSON.parse(text)).toEqual({ error: { code: 'internal' } });
    expect(text).not.toContain('secret internal detail');
    expect(log).toHaveBeenCalledTimes(1);
  });
});

describe('static asset fallback', () => {
  const assets = vi.fn(async (req: Request) => new Response(`asset:${new URL(req.url).pathname}`));

  afterEach(() => assets.mockClear());

  it('answers a missing script with 404 and still serves the page for an app route', async () => {
    const spa = '<!doctype html><html><title>Vision</title></html>';
    const assets = vi.fn(
      async () => new Response(spa, { status: 200, headers: { 'content-type': 'text/html' } }),
    );
    const missing = await testApp({}, { assets }).request(`${ORIGIN}/assets/missing.js`);
    const body = await missing.text();
    expect(missing.status, body).toBe(404);
    expect(missing.headers.get('cache-control')).toBe('no-store');
    expect(body).not.toContain('Vision');
    expect(body).not.toContain('<html');
    const page = await testApp({}, { assets }).request(`${ORIGIN}/library`);
    expect(page.status).toBe(200);
    expect(await page.text()).toContain('Vision');
  });

  it('serves non-API GET and HEAD requests through the assets handler', async () => {
    const app = testApp({}, { assets });
    const res = await app.request(`${ORIGIN}/library/abc`);
    expect(await res.text()).toBe('asset:/library/abc');
    expectSecurityHeaders(res);
    expect((await app.request(`${ORIGIN}/`, { method: 'HEAD' })).status).toBe(200);
  });

  it('never forwards /api/* or /internal/* to the assets handler', async () => {
    const app = testApp({}, { assets });
    expect((await app.request(`${ORIGIN}/api/nope`)).status).toBe(404);
    expect((await app.request(`${ORIGIN}/internal/nope`)).status).toBe(404);
    expect((await app.request(`${ORIGIN}/%61pi/nope`)).status).toBe(404);
    expect(assets).not.toHaveBeenCalled();
  });

  it('does not forward non-GET methods', async () => {
    const res = await testApp({}, { assets }).request(`${ORIGIN}/library`, { method: 'POST' });
    expect(res.status).toBe(404);
    expect(assets).not.toHaveBeenCalled();
  });

  it('adds the security headers even when the asset response has immutable headers', async () => {
    const immutable = vi.fn(async () => Response.redirect(`${ORIGIN}/elsewhere`, 302));
    const res = await testApp({}, { assets: immutable }).request(`${ORIGIN}/old`);
    expect(res.status).toBe(302);
    expectSecurityHeaders(res);
  });
});

describe('client IP prefix', () => {
  const ipFor = async (ip?: string) => {
    const res = await appWithRoutes().request(`${ORIGIN}/api/ip`, {
      headers: ip === undefined ? {} : { 'CF-Connecting-IP': ip },
    });
    return ((await res.json()) as { ip: string }).ip;
  };

  it('truncates IPv4 to /24', async () => {
    expect(await ipFor('203.0.113.77')).toBe('203.0.113.0/24');
  });

  it('truncates IPv6 to the first three hextets (/48)', async () => {
    expect(await ipFor('2001:db8:85a3:8d3:1319:8a2e:370:7348')).toBe('2001:db8:85a3::/48');
    expect(await ipFor('2001:DB8::1')).toBe('2001:db8:0::/48');
    expect(await ipFor('::1')).toBe('0:0:0::/48');
  });

  it('maps IPv4-mapped IPv6 to the IPv4 /24', async () => {
    expect(await ipFor('::ffff:203.0.113.77')).toBe('203.0.113.0/24');
  });

  it('is "unknown" when the header is missing or not an IP', async () => {
    expect(await ipFor()).toBe('unknown');
    expect(await ipFor('not-an-ip')).toBe('unknown');
    expect(await ipFor('999.1.1.1')).toBe('unknown');
    expect(await ipFor('1.2.3')).toBe('unknown');
    expect(await ipFor('1:2:3:4:5:6:7:8:9')).toBe('unknown');
  });
});

describe('CSRF Origin variants (Task 26)', () => {
  // The Origin must equal the request's own origin byte for byte. (Through `wrangler dev` the local proxy rewrites
  // same-host Origin values, so these are checked in-process.)
  it.each([
    ['userinfo trick', 'http://evil.example@vision.test'],
    ['https for an https app', 'http://vision.test'],
    ['upper case', ORIGIN.toUpperCase()],
    ['host as prefix', `${ORIGIN}.evil.example`],
    ['other port', 'https://vision.test:8443'],
    ['trailing slash', `${ORIGIN}/`],
    ['null', 'null'],
    ['empty', ''],
  ])('rejects %s', async (_name, origin) => {
    const res = await appWithRoutes().request(`${ORIGIN}/api/ok`, {
      method: 'POST',
      headers: { 'X-Vision-Request': '1', Origin: origin },
    });
    expect(res.status).toBe(403);
  });

  it('rejects the header value 0, true and a repeated header', async () => {
    for (const v of ['0', 'true', '1, 1', ' ']) {
      const res = await appWithRoutes().request(`${ORIGIN}/api/ok`, {
        method: 'POST',
        headers: { 'X-Vision-Request': v, Origin: ORIGIN },
      });
      expect(res.status, v).toBe(403);
    }
  });
});

describe('request body limit', () => {
  const big = (bytes: number) => JSON.stringify({ email: 'a@mantu.com', pad: 'A'.repeat(bytes) });
  const post = (path: string, body: BodyInit, headers: Record<string, string> = {}) =>
    appWithRoutes().request(`${ORIGIN}${path}`, {
      method: 'POST',
      headers: { ...csrfHeaders, 'Content-Type': 'application/json', ...headers },
      body,
    });

  it('refuses a JSON body over 64 KiB with 413 on public, auth and staff routes, before it is parsed', async () => {
    for (const path of ['/api/auth/otp/request', '/api/public/s/abc/otp/request', '/api/shares']) {
      const res = await post(path, big(70_000));
      expect(res.status, path).toBe(413);
      expect(await res.json()).toEqual({
        error: { code: 'payload_too_large', message: expect.any(String) },
      });
    }
  });

  it('accepts a body of exactly 64 KiB (65,536 bytes) and refuses one byte more', async () => {
    const exact = (bytes: number) => {
      const base = JSON.stringify({ email: 'a@mantu.com', pad: '' });
      return JSON.stringify({ email: 'a@mantu.com', pad: 'A'.repeat(bytes - base.length) });
    };
    const ok = exact(65_536);
    expect(new TextEncoder().encode(ok).length).toBe(65_536);
    expect((await post('/api/auth/otp/request', ok)).status).not.toBe(413);
    const over = exact(65_537);
    expect(new TextEncoder().encode(over).length).toBe(65_537);
    expect((await post('/api/auth/otp/request', over)).status).toBe(413);
  });

  it('exempts only PUT on an upload part: another method on that path is limited too', async () => {
    const deps = testDeps();
    const app = testApp(deps);
    const admin = await signedIn(deps, 'admin');
    const res = await app.request(
      `${ORIGIN}/api/admin/uploads/01JSEED00000000000000DATA0/parts/1`,
      {
        method: 'POST',
        headers: {
          ...csrfHeaders,
          Cookie: admin.cookie,
          'Content-Type': 'application/octet-stream',
        },
        body: new Uint8Array(200_000),
      },
    );
    expect(res.status).toBe(413);
  });

  it('counts the bytes when the body is streamed without a Content-Length', async () => {
    const stream = new ReadableStream({
      start(controller) {
        const chunk = new TextEncoder().encode('A'.repeat(10_000));
        for (let i = 0; i < 12; i += 1) controller.enqueue(chunk);
        controller.close();
      },
    });
    const res = await appWithRoutes().request(`${ORIGIN}/api/auth/otp/request`, {
      method: 'POST',
      headers: { ...csrfHeaders, 'Content-Type': 'application/json' },
      body: stream,
      // @ts-expect-error duplex is required for a streamed request body
      duplex: 'half',
    });
    expect(res.status).toBe(413);
  });

  it('leaves upload parts alone (they stream up to 8 MiB under their own limit)', async () => {
    const deps = testDeps();
    const app = testApp(deps);
    const admin = await signedIn(deps, 'admin');
    const res = await app.request(
      `${ORIGIN}/api/admin/uploads/01JSEED00000000000000DATA0/parts/1`,
      {
        method: 'PUT',
        headers: {
          ...csrfHeaders,
          Cookie: admin.cookie,
          'Content-Type': 'application/octet-stream',
        },
        body: new Uint8Array(200_000),
      },
    );
    expect(res.status).toBe(404); // reached the route: no such upload
  });
});

describe('Cache-Control on /api', () => {
  it('defaults every API answer without its own policy to no-store, success and error alike', async () => {
    const app = appWithRoutes();
    vi.spyOn(console, 'error').mockImplementation(() => {});
    for (const path of ['/api/ok', '/api/forbidden', '/api/missing', '/api/boom']) {
      const res = await app.request(`${ORIGIN}${path}`);
      expect(res.headers.get('cache-control'), path).toBe('no-store');
    }
  });

  it('keeps a policy a route set itself (a poster sets its own private cache)', async () => {
    const app = testApp();
    app.get('/api/own', (c) => c.json({}, 200, { 'Cache-Control': 'private, max-age=300' }));
    expect((await app.request(`${ORIGIN}/api/own`)).headers.get('cache-control')).toBe(
      'private, max-age=300',
    );
  });

  it('does not touch static assets', async () => {
    const assets = async () =>
      new Response('x', { headers: { 'Cache-Control': 'max-age=31536000, immutable' } });
    const res = await testApp({}, { assets }).request(`${ORIGIN}/assets/app.js`);
    expect(res.headers.get('cache-control')).toBe('max-age=31536000, immutable');
  });
});

describe('cache policy for hashed assets, HTML and API', () => {
  const HOSTILE = {
    'Content-Security-Policy': "script-src 'unsafe-inline'",
    'X-Frame-Options': 'ALLOWALL',
    'Strict-Transport-Security': 'max-age=0',
  };

  function cachingApp() {
    const assets = async (request: Request) => {
      const path = new URL(request.url).pathname;
      if (path === '/' || path.endsWith('.html')) {
        return new Response('<!doctype html><title>Vision</title>', {
          headers: {
            'Content-Type': 'text/html; charset=utf-8',
            ...HOSTILE,
          },
        });
      }
      if (path.startsWith('/assets/tesseract/')) {
        return new Response('worker', {
          headers: {
            'Content-Type': 'text/javascript',
            'Cache-Control': 'public, max-age=0, must-revalidate',
            ...HOSTILE,
          },
        });
      }
      return new Response('asset', {
        headers: {
          'Content-Type': 'text/javascript',
          'Cache-Control': 'public, max-age=0, must-revalidate',
          ...HOSTILE,
        },
      });
    };
    const app = testApp({}, { assets });
    app.get('/api/ok', (c) => c.json({ ok: true }));
    app.get('/api/own', (c) => c.json({}, 200, { 'Cache-Control': 'private, max-age=300' }));
    return app;
  }

  it.each([
    '/assets/index-AbcdEfgh.js',
    '/assets/index-AbcdEfgh.css',
    '/assets/space-grotesk-latin-400-normal-Abcdefgh.woff2',
    '/assets/wave-QwErTy12.webp',
    '/assets/wave-QwErTy12.avif',
  ])('serves hashed %s as public, immutable for a year', async (path) => {
    const res = await cachingApp().request(`${ORIGIN}${path}`);
    expect(res.headers.get('cache-control')).toBe('public, max-age=31536000, immutable');
    expectSecurityHeaders(res, 'no-referrer');
  });

  it.each(['/', '/index.html'])('keeps HTML %s at max-age=0', async (path) => {
    const res = await cachingApp().request(`${ORIGIN}${path}`);
    expect(res.headers.get('content-type')).toContain('text/html');
    expect(res.headers.get('cache-control')).toBe('public, max-age=0, must-revalidate');
    expectSecurityHeaders(res);
  });

  it('keeps no-store and no-referrer on the sign-in link token page', async () => {
    const token = 'A'.repeat(43);
    const assets = async () =>
      new Response('<!doctype html><title>Confirm</title>', {
        headers: {
          'Content-Type': 'text/html; charset=utf-8',
          'Cache-Control': 'no-store',
        },
      });
    const res = await testApp({}, { assets }).request(`${ORIGIN}/sign-in/link/${token}`);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('text/html');
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(res.headers.get('referrer-policy')).toBe('no-referrer');
  });

  it('keeps a private policy a route already set', async () => {
    const app = testApp();
    app.get('/reports/private', (c) =>
      c.html('<p>Synthetic</p>', 200, { 'Cache-Control': 'private, max-age=300' }),
    );
    const res = await app.request(`${ORIGIN}/reports/private`);
    expect(res.headers.get('content-type')).toContain('text/html');
    expect(res.headers.get('cache-control')).toBe('private, max-age=300');

    const assets = async () =>
      new Response('asset', {
        headers: {
          'Content-Type': 'text/javascript',
          'Cache-Control': 'private, max-age=60',
        },
      });
    const hashed = await testApp({}, { assets }).request(`${ORIGIN}/assets/index-AbcdEfgh.js`);
    expect(hashed.headers.get('cache-control')).toBe('private, max-age=60');
  });

  it('fills max-age=0 on HTML that has no cache policy, and leaves a public one in place', async () => {
    const plain = async (request: Request) => {
      const path = new URL(request.url).pathname;
      if (path === '/sign-in') {
        return new Response('<!doctype html><title>Sign in</title>', {
          headers: {
            'Content-Type': 'text/html; charset=utf-8',
            'Cache-Control': 'public, max-age=0',
          },
        });
      }
      return new Response('<!doctype html><title>Vision</title>', {
        headers: { 'Content-Type': 'text/html; charset=utf-8' },
      });
    };
    const app = testApp({}, { assets: plain });
    const home = await app.request(`${ORIGIN}/`);
    expect(home.headers.get('cache-control')).toBe('public, max-age=0, must-revalidate');
    const signIn = await app.request(`${ORIGIN}/sign-in`);
    expect(signIn.headers.get('cache-control')).toBe('public, max-age=0');
  });

  it('leaves API answers no-store unless the route set a policy, and does not cache tesseract files', async () => {
    const app = cachingApp();
    expect((await app.request(`${ORIGIN}/api/ok`)).headers.get('cache-control')).toBe('no-store');
    expect((await app.request(`${ORIGIN}/api/missing`)).headers.get('cache-control')).toBe(
      'no-store',
    );
    expect((await app.request(`${ORIGIN}/api/own`)).headers.get('cache-control')).toBe(
      'private, max-age=300',
    );
    const worker = await app.request(`${ORIGIN}/assets/tesseract/worker.min.js`);
    expect(worker.headers.get('cache-control')).toBe('public, max-age=0, must-revalidate');
    expect(worker.headers.get('cache-control')).not.toContain('immutable');
    expect(worker.headers.get('content-security-policy')).toContain("'wasm-unsafe-eval'");
    expect(worker.headers.get('referrer-policy')).toBe('no-referrer');
  });
});

describe('Cache-Control on the admin sign-in link page', () => {
  const html = '<!doctype html><html><title>Vision</title></html>';
  const assets = async () =>
    new Response(html, {
      headers: {
        'content-type': 'text/html; charset=utf-8',
        'Cache-Control': 'public, max-age=0',
      },
    });

  it('replaces public max-age=0 with no-store on the confirm page', async () => {
    const app = testApp({}, { assets });
    const token = 'A'.repeat(43);
    for (const path of [`/sign-in/link/${token}`, '/sign-in/link']) {
      const res = await app.request(`${ORIGIN}${path}`);
      expect(res.status, path).toBe(200);
      expect(res.headers.get('content-type'), path).toContain('text/html');
      expect(res.headers.get('cache-control'), path).toBe('no-store');
      expect(res.headers.get('referrer-policy'), path).toBe('no-referrer');
    }
  });

  it('leaves the ordinary sign-in shell on public max-age=0', async () => {
    const res = await testApp({}, { assets }).request(`${ORIGIN}/sign-in`);
    expect(res.headers.get('cache-control')).toBe('public, max-age=0');
    expect(res.headers.get('referrer-policy')).toBe('strict-origin-when-cross-origin');
  });

  it('sends no-referrer and no-store for mixed case, a trailing slash, and an encoded segment', async () => {
    const app = testApp({}, { assets });
    const token = 'A'.repeat(43);
    const paths = [
      `/Sign-in/link/${token}`,
      `/sign-in/Link/${token}`,
      `/SIGN-IN/LINK/${token}/`,
      `/sign-in/%6Cink/${token}`,
      `/sign-in/link/${token}/`,
    ];
    for (const path of paths) {
      const res = await app.request(`${ORIGIN}${path}`);
      expect(res.status, path).toBe(200);
      expect(res.headers.get('content-type'), path).toContain('text/html');
      expect(res.headers.get('cache-control'), path).toBe('no-store');
      expect(res.headers.get('referrer-policy'), path).toBe('no-referrer');
    }
  });

  it('does not treat a lookalike spelling as the confirm page', async () => {
    const app = testApp({}, { assets });
    for (const path of ['/sign-in/linker', '/Sign-in/linker', '/sign-in/%6Cinker']) {
      const res = await app.request(`${ORIGIN}${path}`);
      expect(res.headers.get('cache-control'), path).toBe('public, max-age=0');
      expect(res.headers.get('referrer-policy'), path).toBe('strict-origin-when-cross-origin');
    }
  });
});

describe('sensitive routes stay sensitive after the path is canonicalised', () => {
  const token = 'A'.repeat(43);
  const html = '<!doctype html><html><title>Vision</title></html>';
  const assets = async () =>
    new Response(html, {
      headers: {
        'content-type': 'text/html; charset=utf-8',
        'Cache-Control': 'public, max-age=0',
      },
    });
  const routes = [
    { name: 'share page', path: `/s/${token}`, confirm: false },
    { name: 'access share', path: `/auth/s/${token}`, confirm: false },
    { name: 'public api', path: `/api/public/s/${token}`, confirm: false },
    { name: 'asset', path: '/assets/app.js', confirm: false },
    { name: 'confirm page', path: `/sign-in/link/${token}`, confirm: true },
    { name: 'auth link', path: `/api/auth/link/${token}`, confirm: false },
  ];

  function hidden(path: string): { kind: string; value: string }[] {
    const rest = path.slice(1);
    const slash = rest.indexOf('/');
    const head = slash === -1 ? rest : rest.slice(0, slash);
    const tail = slash === -1 ? '' : rest.slice(slash + 1);
    const atSlash = (encoded: string) => (slash === -1 ? `/${head}` : `/${head}${encoded}${tail}`);
    return [
      { kind: '%252F', value: atSlash('%252F') },
      { kind: '%25252F', value: atSlash('%25252F') },
      { kind: 'mixed case', value: path.replace(/[a-z]/g, (letter) => letter.toUpperCase()) },
      { kind: '%2f', value: atSlash('%2f') },
      { kind: '//', value: `//${rest}` },
      { kind: 'trailing slash', value: `${path}/` },
    ];
  }

  const cases = routes.flatMap((route) =>
    hidden(route.path).map((variant) => ({ ...route, ...variant })),
  );

  it.each(cases)('$name sends no-referrer for $kind', async ({ value, confirm }) => {
    const res = await testApp({}, { assets }).request(`${ORIGIN}${value}`);
    expect(res.headers.get('referrer-policy'), value).toBe('no-referrer');
    if (confirm) expect(res.headers.get('cache-control'), value).toBe('no-store');
  });

  it('pins no-store on a sign-in link, an API error, and an API success', async () => {
    const app = appWithRoutes();
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const token = 'A'.repeat(43);
    const html = '<!doctype html><html><title>Vision</title></html>';
    const linked = testApp(
      {},
      {
        assets: async () =>
          new Response(html, {
            headers: {
              'content-type': 'text/html; charset=utf-8',
              'Cache-Control': 'public, max-age=0',
            },
          }),
      },
    );
    const confirm = await linked.request(`${ORIGIN}/sign-in/link/${token}`);
    const forbidden = await app.request(`${ORIGIN}/api/forbidden`);
    const ok = await app.request(`${ORIGIN}/api/ok`);
    expect(confirm.headers.get('cache-control')).toBe('no-store');
    expect(confirm.headers.get('referrer-policy')).toBe('no-referrer');
    expect(forbidden.headers.get('cache-control')).toBe('no-store');
    expect(ok.headers.get('cache-control')).toBe('no-store');
  });

  it('fails closed on a path that cannot be decoded', async () => {
    const app = testApp({}, { assets });
    const over = `/sign-in%2525252Flink/${token}`;
    for (const path of ['/sign-in/%', '/sign-in/%ZZ', '/library/%ZZ', over]) {
      const res = await app.request(`${ORIGIN}${path}`);
      expect(res.headers.get('referrer-policy'), path).toBe('no-referrer');
      expect(res.headers.get('cache-control'), path).toBe('no-store, private');
    }
  });
});

describe('sign-in cache decode mutants', () => {
  const token = 'A'.repeat(43);
  const assets = async () =>
    new Response('<!doctype html><title>Vision</title>', {
      headers: {
        'content-type': 'text/html; charset=utf-8',
        'Cache-Control': 'public, max-age=0',
      },
    });

  async function confirmHeaders(path: string) {
    const res = await testApp({}, { assets }).request(`${ORIGIN}${path}`);
    return {
      confirm: isSignInLinkPage(path),
      referrer: res.headers.get('referrer-policy'),
      cache: res.headers.get('cache-control'),
    };
  }

  it('kills the no-decode mutant: %252F is the confirm page', async () => {
    const got = await confirmHeaders(`/sign-in%252Flink/${token}`);
    expect(got.confirm).toBe(true);
    expect(got.referrer).toBe('no-referrer');
    expect(got.cache).toBe('no-store');
  });

  it('kills the decodeURI mutant: %2F is the confirm page', async () => {
    const got = await confirmHeaders(`/sign-in%2Flink/${token}`);
    expect(got.confirm).toBe(true);
    expect(got.referrer).toBe('no-referrer');
    expect(got.cache).toBe('no-store');
  });

  it('kills the no-catch mutant: a malformed percent is private and not referred', async () => {
    const got = await confirmHeaders('/sign-in/%');
    expect(got.confirm).toBe(false);
    expect(got.referrer).toBe('no-referrer');
    expect(got.cache).toBe('no-store, private');
  });

  it('kills the double-decode mutant: %25252F is the confirm page', async () => {
    const got = await confirmHeaders(`/sign-in%25252Flink/${token}`);
    expect(got.confirm).toBe(true);
    expect(got.referrer).toBe('no-referrer');
    expect(got.cache).toBe('no-store');
  });
});
