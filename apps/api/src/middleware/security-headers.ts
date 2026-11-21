import type { MiddlewareHandler } from 'hono';
import {
  isApiPath,
  isKnowledgeShell,
  isNoReferrerPath,
  isOcrAsset,
  isSignInLinkPage,
} from '../paths.js';
import type { AppEnv } from '../types.js';

const CSP_TAIL = [
  "style-src 'self'",
  "style-src-attr 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "media-src 'self' blob:",
  "worker-src 'self' blob:",
  "font-src 'self'",
  "connect-src 'self'",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join('; ');

/**
 * Tesseract compiles its WebAssembly on the knowledge page and in the worker that page loads.
 * `wasm-unsafe-eval` is that allowance. It does not allow JavaScript eval, and it is not a
 * language-data exception. Public share pages and every other response leave it off.
 */
function contentSecurityPolicy(path: string): string {
  const script =
    isKnowledgeShell(path) || isOcrAsset(path)
      ? "script-src 'self' 'wasm-unsafe-eval'"
      : "script-src 'self'";
  return `default-src 'self'; ${script}; ${CSP_TAIL}`;
}

const STATIC_HEADERS: Readonly<Record<string, string>> = {
  'Strict-Transport-Security': 'max-age=63072000; includeSubDomains',
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=(), payment=(), usb=()',
};

/** Adds the security headers to every response: API, error, and static assets alike. */
export const securityHeaders: MiddlewareHandler<AppEnv> = async (c, next) => {
  await next();
  // Assigning first matters: Hono's `c.res` setter copies the previous response's headers over the
  // new one, so setting headers beforehand would let a handler or asset response override ours.
  // The rebuild also makes headers mutable on fetcher (ASSETS) and Response.redirect() responses.
  c.res = new Response(c.res.body, c.res);
  const headers = c.res.headers;
  headers.set('Content-Security-Policy', contentSecurityPolicy(c.req.path));
  for (const [name, value] of Object.entries(STATIC_HEADERS)) headers.set(name, value);
  // API answers carry personal data: unless a route chose its own policy (posters, segments), nothing is cached.
  if (isApiPath(c.req.path) && !headers.has('Cache-Control'))
    headers.set('Cache-Control', 'no-store');
  // Workers assets mark the SPA shell `public, max-age=0`, which a shared cache may still store. The confirm
  // page's URL contains the single-use token, so that HTML is not stored.
  const contentType = headers.get('content-type');
  if (isSignInLinkPage(c.req.path) && (contentType ?? '').toLowerCase().includes('text/html'))
    headers.set('Cache-Control', 'no-store');
  headers.set(
    'Referrer-Policy',
    isNoReferrerPath(c.req.path) ? 'no-referrer' : 'strict-origin-when-cross-origin',
  );
};
