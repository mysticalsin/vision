import type { MiddlewareHandler } from 'hono';
import {
  isApiPath,
  isBidShell,
  isKnowledgeShell,
  isNoReferrerPath,
  isOcrAsset,
  prefetchExclusion,
} from '../paths.js';
import type { AppEnv } from '../types.js';

const CSP_BEFORE_CONNECT = [
  "style-src 'self'",
  "style-src-attr 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "media-src 'self' blob:",
  "worker-src 'self' blob:",
  "font-src 'self'",
].join('; ');

const CSP_AFTER_CONNECT = [
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join('; ');

function allowsDirectUploadConnect(path: string): boolean {
  const lower = path.toLowerCase();
  return !(
    lower === '/s' ||
    lower.startsWith('/s/') ||
    lower === '/p' ||
    lower.startsWith('/p/') ||
    lower === '/for' ||
    lower.startsWith('/for/') ||
    lower === '/d' ||
    lower.startsWith('/d/') ||
    lower === '/auth/s' ||
    lower.startsWith('/auth/s/') ||
    lower === '/api/public' ||
    lower.startsWith('/api/public/')
  );
}

/**
 * Tesseract compiles its WebAssembly on the knowledge page, the bid page, and the worker
 * those pages load. `wasm-unsafe-eval` is that allowance. It does not allow JavaScript eval,
 * and it is not a language-data exception. Public share pages and every other response leave it off.
 */
function contentSecurityPolicy(path: string, directUploadOrigin?: string): string {
  const script =
    isKnowledgeShell(path) || isBidShell(path) || isOcrAsset(path)
      ? "script-src 'self' 'wasm-unsafe-eval'"
      : "script-src 'self'";
  const connect =
    directUploadOrigin && allowsDirectUploadConnect(path)
      ? `connect-src 'self' ${directUploadOrigin}`
      : "connect-src 'self'";
  return `default-src 'self'; ${script}; ${CSP_BEFORE_CONNECT}; ${connect}; ${CSP_AFTER_CONNECT}`;
}

const STATIC_HEADERS: Readonly<Record<string, string>> = {
  'Strict-Transport-Security': 'max-age=63072000; includeSubDomains',
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=(), payment=(), usb=()',
};

/** Vite content hashes are base64url and at least 8 characters, after a hyphen. */
const HASHED_ASSET = /^\/assets\/(?:[^/]+\/)*[^/]+-[A-Za-z0-9_]{8,}(?:\.[A-Za-z0-9]+)+$/;
const IMMUTABLE = 'public, max-age=31536000, immutable';
const REVALIDATE = 'public, max-age=0, must-revalidate';

/** `no-store` and `private` are a route's decision. A public lifetime would weaken either. */
function keepsPrivateCache(headers: Headers): boolean {
  const value = (headers.get('Cache-Control') ?? '').toLowerCase();
  return value.includes('no-store') || value.includes('private');
}

/**
 * Fills a cache policy only when the response has none, and never replaces
 * `no-store` or `private`. Hashed build output is the exception: a public
 * `max-age=0` from the asset host becomes immutable for a year, and a failed
 * hashed asset is not stored. A public policy that is already present,
 * including the sign-in shell's `public, max-age=0`, is left as it arrived.
 * #52 sets `no-store` on `/sign-in/link` HTML; that assignment is safe before
 * or after this function.
 */
function applyCachePolicy(path: string, status: number, headers: Headers): void {
  if (keepsPrivateCache(headers)) return;

  if (isApiPath(path)) {
    if (!headers.has('Cache-Control')) headers.set('Cache-Control', 'no-store');
    return;
  }
  if (HASHED_ASSET.test(path)) {
    headers.set('Cache-Control', status === 200 || status === 304 ? IMMUTABLE : 'no-store');
    return;
  }
  if (headers.has('Cache-Control')) return;
  const type = (headers.get('content-type') ?? '').toLowerCase();
  if (path === '/' || path.endsWith('.html') || type.includes('text/html')) {
    headers.set('Cache-Control', REVALIDATE);
  }
}

/** Builds security headers middleware, optionally allowing one exact R2 origin for direct uploads on staff pages. */
export function createSecurityHeaders(directUploadOrigin?: string): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    await next();
    // Assigning first matters: Hono's `c.res` setter copies the previous response's headers over the
    // new one, so setting headers beforehand would let a handler or asset response override ours.
    // The rebuild also makes headers mutable on fetcher (ASSETS) and Response.redirect() responses.
    c.res = new Response(c.res.body, c.res);
    const headers = c.res.headers;
    headers.set('Content-Security-Policy', contentSecurityPolicy(c.req.path, directUploadOrigin));
    for (const [name, value] of Object.entries(STATIC_HEADERS)) headers.set(name, value);
    // API answers carry personal data: unless a route chose its own policy (posters, segments), nothing is cached.
    // The confirm page is excluded from caches and from link prefetchers: its URL holds the single-use token.
    // Workers assets mark the SPA shell `public, max-age=0`, which a shared cache may still store.
    // A path that cannot be canonicalised is private as well as unstored, so the unread token is not cached.
    // applyCachePolicy respects an existing no-store or private value.
    const exclusion = prefetchExclusion(c.req.path);
    const contentType = (headers.get('content-type') ?? '').toLowerCase();
    if (exclusion === 'no-store-private') {
      headers.set('Cache-Control', 'no-store, private');
    } else if (exclusion === 'confirm-page' && contentType.includes('text/html')) {
      headers.set('Cache-Control', 'no-store');
    }
    applyCachePolicy(c.req.path, c.res.status, headers);
    headers.set(
      'Referrer-Policy',
      isNoReferrerPath(c.req.path) ? 'no-referrer' : 'strict-origin-when-cross-origin',
    );
  };
}

/** Adds the security headers to every response: API, error, and static assets alike. */
export const securityHeaders: MiddlewareHandler<AppEnv> = createSecurityHeaders();
