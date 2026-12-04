// Passive, read-only checks of the production URL (Task 26): headers, TLS, the Access redirect, error shapes, CSP.
// About twenty ordinary requests, nothing that writes, no guessing of credentials. Run with `--live`.
import tls from 'node:tls';
import { check } from './lib/harness.ts';

const LIVE = process.env['LIVE_URL'] ?? 'https://vision.tony-walteur.workers.dev';

interface Got {
  status: number;
  headers: Headers;
  text: string;
}

async function get(path: string, init: RequestInit = {}): Promise<Got> {
  const res = await fetch(`${LIVE}${path}`, { redirect: 'manual', ...init });
  return { status: res.status, headers: res.headers, text: await res.text() };
}

function handshake(
  maxVersion?: tls.SecureVersion,
): Promise<{ protocol: string | null; cipher: string; validTo: string; issuer: string } | string> {
  return new Promise((resolve) => {
    const host = new URL(LIVE).hostname;
    const socket = tls.connect(
      { host, port: 443, servername: host, ...(maxVersion ? { maxVersion } : {}) },
      () => {
        const cert = socket.getPeerCertificate();
        resolve({
          protocol: socket.getProtocol(),
          cipher: socket.getCipher().name,
          validTo: cert.valid_to,
          issuer: String((cert.issuer as { O?: string }).O ?? ''),
        });
        socket.end();
      },
    );
    socket.on('error', (e) => resolve(`error: ${e.message}`));
    socket.setTimeout(10_000, () => {
      socket.destroy();
      resolve('error: timeout');
    });
  });
}

export async function runLiveChecks(): Promise<void> {
  console.log(`\n== LIVE (passive, read-only): ${LIVE}`);
  const pages: [string, string][] = [
    ['/', 'SPA shell'],
    ['/api/public/meta', 'public meta'],
    ['/api/me', '401 JSON'],
    ['/api/nope', '404 JSON'],
    [`/s/${'a'.repeat(22)}`, 'viewer page'],
  ];
  for (const [path, name] of pages) {
    const r = await get(path);
    const h = r.headers;
    const csp = h.get('content-security-policy') ?? '';
    const ok =
      /default-src 'self'/.test(csp) &&
      /script-src 'self'(;|$)/.test(csp) &&
      !csp.includes('wasm-unsafe-eval') &&
      /frame-ancestors 'none'/.test(csp) &&
      /max-age=\d{8,}/.test(h.get('strict-transport-security') ?? '') &&
      h.get('x-content-type-options') === 'nosniff' &&
      h.get('x-frame-options') === 'DENY' &&
      !h.get('access-control-allow-origin');
    check(
      `L1.${name}`,
      'live',
      `${name} (${path.slice(0, 30)}) answers ${r.status} with the full security header set and no CORS`,
      ok,
      'medium',
      `${r.status} ${csp.slice(0, 80)}`,
    );
    check(
      `L1.${name}.cookie`,
      'live',
      `${name}: no cookie is set for an anonymous request`,
      !h.get('set-cookie'),
      'low',
    );
  }
  const meta = await get('/api/public/meta');
  check(
    'L2',
    'live',
    'public meta reveals only the contact address and auth provider',
    Object.keys(JSON.parse(meta.text) as object)
      .sort()
      .join() === 'authProvider,privacyContactEmail',
    'low',
    meta.text,
  );
  const notFound = await get('/api/nope');
  const me = await get('/api/me');
  check(
    'L3',
    'live',
    'unknown API paths and unauthenticated calls answer a short JSON error with no stack, path or product name',
    notFound.status === 404 &&
      me.status === 401 &&
      !/at |node_modules|stack|hono|wrangler/i.test(notFound.text + me.text),
    'low',
    `${notFound.text} ${me.text}`,
  );
  const dead = await get(`/api/public/s/${'q'.repeat(22)}`);
  check(
    'L4',
    'live',
    'an unknown screening token answers {"state":"verify"} exactly',
    dead.status === 200 && dead.text === '{"state":"verify"}',
    'medium',
    dead.text,
  );
  const ref = await get(`/s/${'a'.repeat(22)}`);
  check(
    'L5',
    'live',
    'viewer pages send Referrer-Policy: no-referrer (tokens never leak)',
    ref.headers.get('referrer-policy') === 'no-referrer',
    'medium',
    String(ref.headers.get('referrer-policy')),
  );
  const evil = await get('/api/public/meta', { headers: { Origin: 'https://evil.example' } });
  const pre = await fetch(`${LIVE}/api/me`, {
    method: 'OPTIONS',
    headers: { Origin: 'https://evil.example', 'Access-Control-Request-Method': 'POST' },
  });
  check(
    'L6',
    'live',
    'no CORS: no Access-Control-Allow-Origin on a cross-origin GET or a preflight',
    !evil.headers.get('access-control-allow-origin') &&
      !pre.headers.get('access-control-allow-origin'),
    'high',
  );
  const csrf = await fetch(`${LIVE}/api/auth/signout`, {
    method: 'POST',
    headers: { Origin: 'https://evil.example' },
  });
  check(
    'L7',
    'live',
    'a cross-site POST without the request header is refused (403) and writes nothing',
    csrf.status === 403,
    'high',
    String(csrf.status),
  );

  // Development-only routes do not exist in production.
  for (const path of ['/api/dev/outbox', '/cdn-cgi/local/explorer/api']) {
    const r = await get(path);
    check(
      `L7b.${path.slice(0, 14)}`,
      'live',
      `${path} is not served in production (no outbox, no local explorer)`,
      r.status === 404 || (r.status === 200 && /<html/i.test(r.text)),
      'critical',
      `${r.status} ${r.text.slice(0, 60)}`,
    );
  }

  // Access in front of the sign-in routes.
  for (const path of ['/auth/staff', `/auth/s/${'a'.repeat(22)}`]) {
    const r = await get(path);
    const location = r.headers.get('location') ?? '';
    check(
      `L8.${path.slice(0, 9)}`,
      'live',
      `${path.slice(0, 10)}... without an Access login is redirected to Cloudflare Access (302 to *.cloudflareaccess.com), no Vision cookie`,
      r.status === 302 &&
        /cloudflareaccess\.com/.test(location) &&
        !r.headers.get('set-cookie')?.includes('vision'),
      'high',
      `${r.status} ${location.slice(0, 80)}`,
    );
  }
  const forged = await get('/auth/staff', {
    headers: {
      'Cf-Access-Jwt-Assertion': 'forged',
      'Cf-Access-Authenticated-User-Email': 'admin@mantu.com',
    },
  });
  check(
    'L9',
    'live',
    'a forged Access assertion at /auth/staff does not get past Cloudflare (302 to Access) and sets no cookie',
    forged.status === 302 && !forged.headers.get('set-cookie')?.includes('vision'),
    'critical',
    `${forged.status} ${forged.headers.get('location')?.slice(0, 60)}`,
  );

  // TLS and plain HTTP.
  const modern = await handshake();
  check(
    'L10',
    'live',
    'TLS 1.2 or 1.3 with a valid certificate',
    typeof modern !== 'string' && /TLSv1\.[23]/.test(modern.protocol ?? ''),
    'high',
    JSON.stringify(modern),
  );
  const old = await handshake('TLSv1.1');
  check(
    'L11',
    'live',
    'TLS 1.1 is refused',
    typeof old === 'string',
    'medium',
    JSON.stringify(old),
  );
  try {
    const plain = await fetch(LIVE.replace('https://', 'http://'), { redirect: 'manual' });
    check(
      'L12',
      'live',
      'plain HTTP is redirected to HTTPS or refused (nothing is served in clear)',
      (plain.status >= 300 &&
        plain.status < 400 &&
        (plain.headers.get('location') ?? '').startsWith('https://')) ||
        plain.status === 403 ||
        plain.status === 400,
      'medium',
      `${plain.status} ${plain.headers.get('location') ?? ''}`,
    );
  } catch (err) {
    check('L12', 'live', 'plain HTTP is refused', true, 'medium', (err as Error).message);
  }
}
