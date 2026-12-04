import { base64url, constantTimeEqual, fromBase64url, hmacSha256Base64url } from './crypto.js';

/**
 * Scoped bearer tokens for the Worker's internal storage endpoints. The Worker mints one per media job
 * and hands it to the media container: it may read the job's source and read/write under the job's
 * output prefix, nothing else.
 *
 * Format: base64url(JSON claims) + '.' + base64url(HMAC-SHA256(payload part)).
 */

/** A media job (transcode, frames, OCR of a large source) can run for hours. */
export const MEDIA_TOKEN_TTL_MS = 6 * 60 * 60 * 1000;

const MAX_KEY_LENGTH = 1024;
const MAX_TOKEN_LENGTH = 4096;

const RUN_ID = /^[A-Za-z0-9_-]{1,100}$/;

export interface MediaTokenClaims {
  /** Output prefix; ends with '/'. GET and PUT are allowed under it. */
  prefix: string;
  /** The uploaded source object; GET only. */
  sourceKey: string;
  /** Expiry, epoch milliseconds. */
  exp: number;
  /** Optional workflow instance id bound to this job for completion callback wakeups. */
  runId?: string;
}

export type MediaTokenVerdict = 'allowed' | 'unauthenticated' | 'forbidden';

/**
 * Whether `key` is a plain object key. Applied to the key exactly as decoded once from the URL and
 * before any prefix comparison, so traversal tricks (`..`, `//`, backslashes, control characters,
 * a leading slash) can never be reinterpreted by a later layer.
 */
export function isSafeMediaKey(key: string): boolean {
  if (key.length === 0 || key.length > MAX_KEY_LENGTH) return false;
  if (key.startsWith('/') || key.includes('//') || key.includes('..') || key.includes('\\')) {
    return false;
  }
  for (let i = 0; i < key.length; i++) {
    const code = key.charCodeAt(i);
    if (code < 0x20 || code === 0x7f) return false;
  }
  return true;
}

function isSafePrefix(prefix: string): boolean {
  return prefix.endsWith('/') && isSafeMediaKey(prefix);
}

const signature = (payload: string, secret: string) => hmacSha256Base64url(secret, payload);

export async function signMediaToken(claims: MediaTokenClaims, secret: string): Promise<string> {
  if (!isSafePrefix(claims.prefix))
    throw new Error('media token prefix must be a safe key ending in /');
  if (!isSafeMediaKey(claims.sourceKey) || claims.sourceKey.endsWith('/')) {
    throw new Error('media token sourceKey must be a safe object key');
  }
  if (!Number.isFinite(claims.exp)) throw new Error('media token exp must be a finite number');
  if (claims.runId !== undefined && !RUN_ID.test(claims.runId)) {
    throw new Error('media token runId must be a safe workflow id');
  }
  const body = {
    prefix: claims.prefix,
    sourceKey: claims.sourceKey,
    exp: claims.exp,
    ...(claims.runId !== undefined ? { runId: claims.runId } : {}),
  };
  const payload = base64url(new TextEncoder().encode(JSON.stringify(body)));
  return `${payload}.${await signature(payload, secret)}`;
}

function parseClaims(payload: string): MediaTokenClaims | null {
  const bytes = fromBase64url(payload);
  if (!bytes) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(new TextDecoder('utf-8', { fatal: true, ignoreBOM: false }).decode(bytes));
  } catch {
    return null;
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return null;
  const { prefix, sourceKey, exp, runId } = parsed as Record<string, unknown>;
  if (typeof prefix !== 'string' || typeof sourceKey !== 'string') return null;
  if (typeof exp !== 'number' || !Number.isFinite(exp)) return null;
  if (runId !== undefined && (typeof runId !== 'string' || !RUN_ID.test(runId))) return null;
  if (!isSafePrefix(prefix) || !isSafeMediaKey(sourceKey)) return null;
  return { prefix, sourceKey, exp, ...(typeof runId === 'string' ? { runId } : {}) };
}

async function verifySignatureAndClaims(
  token: string,
  secret: string,
  now: number,
): Promise<MediaTokenClaims | null> {
  if (token.length === 0 || token.length > MAX_TOKEN_LENGTH) return null;
  const parts = token.split('.');
  const [payload, presented] = parts;
  if (parts.length !== 2 || !payload || !presented) return null;
  if (!constantTimeEqual(await signature(payload, secret), presented)) return null;
  const claims = parseClaims(payload);
  if (!claims || now >= claims.exp) return null;
  return claims;
}

/**
 * `unauthenticated`: malformed, tampered or expired token (HTTP 401). `forbidden`: genuine token, but the
 * key or method is outside its scope (HTTP 403). The signature is checked in constant time before any
 * claim is read.
 */
export async function verifyMediaToken(
  token: string,
  request: { key: string; method: 'GET' | 'PUT' },
  secret: string,
  now: number,
): Promise<MediaTokenVerdict> {
  const claims = await verifySignatureAndClaims(token, secret, now);
  if (!claims) return 'unauthenticated';

  const { key, method } = request;
  if (!isSafeMediaKey(key)) return 'forbidden';
  const underPrefix = key.startsWith(claims.prefix);
  if (method === 'PUT') return underPrefix && key !== claims.sourceKey ? 'allowed' : 'forbidden';
  return underPrefix || key === claims.sourceKey ? 'allowed' : 'forbidden';
}

/**
 * Verifies a container completion callback token and returns its bound workflow `runId`.
 * Returns `'unauthenticated'` on bad/expired signature, `'forbidden'` when the token carries no `runId`.
 */
export async function verifyMediaCallbackToken(
  token: string,
  secret: string,
  now: number,
): Promise<{ verdict: 'allowed'; runId: string } | { verdict: 'unauthenticated' | 'forbidden' }> {
  const claims = await verifySignatureAndClaims(token, secret, now);
  if (!claims) return { verdict: 'unauthenticated' };
  if (!claims.runId) return { verdict: 'forbidden' };
  return { verdict: 'allowed', runId: claims.runId };
}
