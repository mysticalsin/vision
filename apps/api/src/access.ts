import type { Context } from 'hono';
import { getCookie } from 'hono/cookie';
import type { AppDeps } from './deps.js';
import type { AppEnv } from './types.js';

/**
 * The email Cloudflare Access vouches for on this request, or null. Access puts a signed JWT in
 * `Cf-Access-Jwt-Assertion` (and in the `CF_Authorization` cookie); it is verified here, never trusted as is.
 * Only meaningful when AUTH_PROVIDER=cloudflare-access: otherwise there is no verifier and the answer is null.
 */
export async function accessEmail(
  c: Context<AppEnv>,
  deps: AppDeps,
  audience: string,
): Promise<string | null> {
  const token = c.req.header('Cf-Access-Jwt-Assertion') ?? getCookie(c, 'CF_Authorization');
  if (!token || !deps.accessVerifier) return null;
  return deps.accessVerifier.verify(token, audience);
}

/**
 * A same-origin relative path only (`/library`, never `//host`, `/\host` or an absolute URL); else `/`.
 * Dot segments are collapsed the way a browser will, so `/.//evil.com` cannot leave as a protocol-relative path.
 */
export function safeNext(next: string | undefined): string {
  if (!next || !/^\/(?![/\\])/.test(next)) return '/';
  for (const ch of next)
    if (ch === '\\' || ch.charCodeAt(0) < 0x20 || ch.charCodeAt(0) === 0x7f) return '/';
  try {
    const url = new URL(next, 'https://vision.invalid');
    if (url.origin !== 'https://vision.invalid') return '/';
    const result = `${url.pathname}${url.search}${url.hash}`;
    return /^\/(?!\/)/.test(result) ? result : '/';
  } catch {
    return '/';
  }
}
