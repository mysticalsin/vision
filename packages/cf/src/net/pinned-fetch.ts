/**
 * Outbound fetch for a bearer token.
 *
 * The origin must be https on port 443 and must equal one allowlist entry after
 * punycode normalisation. A suffix, userinfo, or an IP literal is refused before
 * any call. Dotted, decimal, octal, hex, short, IPv6, and IPv4-mapped forms are
 * all literals. Each redirect is checked the same way, at most three times, and
 * the bearer is not attached once the host changes.
 *
 * A Worker cannot resolve DNS before fetch. An allowlisted name can still be
 * rebound to a private, loopback, link-local, or metadata address. DNS rebinding
 * to a private IP cannot be fully blocked inside Workers.
 */

export const PINNED_FETCH_MAX_REDIRECTS = 3;

const DEFAULT_TIMEOUT_MS = 10_000;
const DEFAULT_MAX_BYTES = 256 * 1024;

export type PinnedFetchReason =
  'off_allowlist' | 'redirect' | 'timeout' | 'too_big' | 'unreachable';

export type PinnedFetchResult =
  { ok: true; response: Response; url: string } | { ok: false; reason: PinnedFetchReason };

export interface PinnedFetchInit {
  allowlist: readonly string[];
  token: string;
  method?: string;
  headers?: HeadersInit;
  body?: BodyInit | null;
  signal?: AbortSignal;
  timeoutMs?: number;
  maxBytes?: number;
  maxRedirects?: number;
}

interface PinnedTarget {
  origin: string;
  href: string;
}

const BLOCKED_HOSTS = new Set([
  'localhost',
  'localhost.localdomain',
  'localtest.me',
  'lvh.me',
  'metadata.google.internal',
  'metadata.goog',
  'nip.io',
  'sslip.io',
]);

const BLOCKED_SUFFIXES = [
  '.localhost',
  '.nip.io',
  '.sslip.io',
  '.localtest.me',
  '.lvh.me',
  '.metadata.goog',
  '.metadata.google.internal',
];

function hasControl(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code <= 0x20 || code === 0x7f) return true;
  }
  return false;
}

function tokenRejected(token: string): boolean {
  if (typeof token !== 'string') return true;
  for (let i = 0; i < token.length; i += 1) {
    const code = token.charCodeAt(i);
    if (code === 0 || code === 10 || code === 13) return true;
  }
  return false;
}

function foldHost(host: string): string {
  let value = host.trim().toLowerCase();
  if (value.startsWith('[') && value.endsWith(']')) value = value.slice(1, -1);
  value = value.replace(/[\u3002\uff0e\uff61]/g, '.');
  value = value.replace(/[\uff10-\uff19]/g, (digit) =>
    String.fromCharCode(digit.charCodeAt(0) - 0xff10 + 0x30),
  );
  for (let i = 0; i < 2; i += 1) {
    if (!value.includes('%')) break;
    try {
      const decoded = decodeURIComponent(value);
      if (decoded === value) break;
      value = decoded;
    } catch {
      break;
    }
  }
  return value;
}

function isNumericPart(part: string): boolean {
  return /^0x[0-9a-f]+$/i.test(part) || /^[0-9]+$/.test(part);
}

/** True for any spelling of an IP literal, including the ones the URL parser rewrites. */
function isIpLiteral(host: string): boolean {
  const folded = foldHost(host);
  if (folded === '') return false;
  if (folded.includes(':')) return true;
  const stripped = folded.replace(/\.+$/g, '');
  if (stripped === '' || stripped.includes(':')) return stripped.includes(':');
  if (/^0x[0-9a-f]+$/i.test(stripped) || /^[0-9]+$/.test(stripped)) return true;
  const parts = stripped.split('.');
  return parts.length > 0 && parts.every((part) => part !== '' && isNumericPart(part));
}

function isBlockedName(hostname: string): boolean {
  const host = foldHost(hostname).replace(/\.+$/g, '');
  if (host === '' || host.split('.').includes('')) return true;
  if (BLOCKED_HOSTS.has(host)) return true;
  return BLOCKED_SUFFIXES.some((suffix) => host.endsWith(suffix));
}

function splitAuthority(authority: string): { host: string; port: string | null } | null {
  if (authority.startsWith('[')) {
    const end = authority.indexOf(']');
    if (end <= 1) return null;
    const host = authority.slice(0, end + 1);
    const rest = authority.slice(end + 1);
    if (rest === '') return { host, port: null };
    const match = /^:(\d+)$/.exec(rest);
    if (!match?.[1]) return null;
    return { host, port: match[1] };
  }
  const colon = authority.lastIndexOf(':');
  if (colon === -1) return { host: authority, port: null };
  const port = authority.slice(colon + 1);
  if (!/^\d+$/.test(port)) return { host: authority, port: null };
  const host = authority.slice(0, colon);
  if (host === '') return null;
  return { host, port };
}

/** https, no userinfo, port 443, not an IP and not a metadata or rebind name. */
function inspect(input: string): PinnedTarget | null {
  if (typeof input !== 'string') return null;
  const trimmed = input.trim();
  if (!/^https:\/\//i.test(trimmed) || trimmed.includes('\\') || hasControl(trimmed)) return null;
  const authority = trimmed.slice(trimmed.indexOf('//') + 2).split(/[/?#]/)[0] ?? '';
  if (authority === '' || authority.includes('@')) return null;
  const split = splitAuthority(authority);
  if (!split || split.host === '' || isIpLiteral(split.host) || isBlockedName(split.host)) {
    return null;
  }
  if (split.port !== null && split.port !== '443') return null;
  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    return null;
  }
  if (url.protocol !== 'https:' || url.port !== '' || url.username !== '' || url.password !== '') {
    return null;
  }
  if (isIpLiteral(url.hostname) || isBlockedName(url.hostname)) return null;
  url.hash = '';
  return { origin: url.origin, href: url.href };
}

/** Exact punycode origin. An allowlist entry is never treated as a suffix. */
function pin(input: string, allowlist: readonly string[]): PinnedTarget | null {
  const target = inspect(input);
  if (!target) return null;
  for (const entry of allowlist) {
    const allowed = inspect(entry);
    if (allowed?.origin === target.origin) return target;
  }
  return null;
}

function isAbort(err: unknown): boolean {
  return err instanceof Error && (err.name === 'TimeoutError' || err.name === 'AbortError');
}

function isRedirect(status: number): boolean {
  return status === 301 || status === 302 || status === 303 || status === 307 || status === 308;
}

function headersFor(
  base: HeadersInit | undefined,
  token: string,
  sendAuth: boolean,
  method: string,
): Headers {
  const headers = new Headers(base);
  headers.delete('authorization');
  headers.delete('proxy-authorization');
  if (method === 'GET' || method === 'HEAD') {
    headers.delete('content-type');
    headers.delete('content-length');
  }
  if (sendAuth) headers.set('authorization', `Bearer ${token}`);
  return headers;
}

function nextHop(
  status: number,
  method: string,
  body: BodyInit | null,
): { method: string; body: BodyInit | null } | null {
  const toGet =
    status === 303 || ((status === 301 || status === 302) && method !== 'GET' && method !== 'HEAD');
  if (toGet) return { method: 'GET', body: null };
  if (body != null && typeof body !== 'string') return null;
  return { method, body };
}

async function cancel(response: Response): Promise<void> {
  try {
    await response.body?.cancel();
  } catch {
    // The body is already unusable. The caller still must not follow it.
  }
}

async function readCapped(
  response: Response,
  maxBytes: number,
): Promise<Uint8Array | 'too_big' | 'timeout' | 'unreachable'> {
  const reader = response.body?.getReader();
  if (!reader) return new Uint8Array();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value || value.byteLength === 0) continue;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel();
        return 'too_big';
      }
      chunks.push(value);
    }
  } catch (err) {
    await reader.cancel().catch(() => undefined);
    return isAbort(err) ? 'timeout' : 'unreachable';
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return bytes;
}

/** A fresh ArrayBuffer. `Uint8Array<ArrayBufferLike>` is not a `Response` body. */
function responseBody(bytes: Uint8Array): ArrayBuffer | null {
  if (bytes.byteLength === 0) return null;
  const copy = new ArrayBuffer(bytes.byteLength);
  new Uint8Array(copy).set(bytes);
  return copy;
}

function cappedResponse(response: Response, bytes: Uint8Array): Response {
  const headers = new Headers();
  const type = response.headers.get('content-type');
  if (type) headers.set('content-type', type);
  const session = response.headers.get('mcp-session-id');
  if (session && session.trim() !== '' && !/[\r\n]/.test(session)) {
    headers.set('mcp-session-id', session.trim());
  }
  return new Response(responseBody(bytes), {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

/**
 * Fetch `url` with the bearer token only while the host stays the one that was pinned.
 * `fetchImpl` is for tests. Production uses the Workers fetch.
 */
export async function pinnedFetch(
  url: string,
  init: PinnedFetchInit,
  fetchImpl: typeof fetch = globalThis.fetch,
): Promise<PinnedFetchResult> {
  if (tokenRejected(init.token)) return { ok: false, reason: 'off_allowlist' };
  const initial = pin(url, init.allowlist);
  if (!initial) return { ok: false, reason: 'off_allowlist' };

  const timeoutMs = init.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const maxBytes = init.maxBytes ?? DEFAULT_MAX_BYTES;
  const maxRedirects = init.maxRedirects ?? PINNED_FETCH_MAX_REDIRECTS;
  const signal = init.signal
    ? AbortSignal.any([init.signal, AbortSignal.timeout(timeoutMs)])
    : AbortSignal.timeout(timeoutMs);

  let current = initial;
  let method = init.method ?? 'GET';
  let body: BodyInit | null = init.body ?? null;

  for (let followed = 0; followed <= maxRedirects; followed += 1) {
    let response: Response;
    try {
      response = await fetchImpl(current.href, {
        method,
        headers: headersFor(init.headers, init.token, current.origin === initial.origin, method),
        body: method === 'GET' || method === 'HEAD' ? null : body,
        redirect: 'manual',
        signal,
      });
    } catch (err) {
      return { ok: false, reason: isAbort(err) ? 'timeout' : 'unreachable' };
    }

    if (response.status === 401 || response.status === 403) {
      await cancel(response);
      return {
        ok: true,
        response: new Response(null, { status: response.status }),
        url: current.href,
      };
    }

    if (isRedirect(response.status)) {
      await cancel(response);
      if (followed === maxRedirects) return { ok: false, reason: 'redirect' };
      const location = response.headers.get('location');
      if (!location) return { ok: false, reason: 'redirect' };
      let resolved: URL;
      try {
        resolved = new URL(location, current.href);
      } catch {
        return { ok: false, reason: 'off_allowlist' };
      }
      const next = pin(resolved.href, init.allowlist);
      if (!next) return { ok: false, reason: 'off_allowlist' };
      const hop = nextHop(response.status, method, body);
      if (!hop) return { ok: false, reason: 'redirect' };
      method = hop.method;
      body = hop.body;
      current = next;
      continue;
    }

    const bytes = await readCapped(response, maxBytes);
    if (typeof bytes === 'string') return { ok: false, reason: bytes };
    return { ok: true, response: cappedResponse(response, bytes), url: current.href };
  }
  return { ok: false, reason: 'redirect' };
}
