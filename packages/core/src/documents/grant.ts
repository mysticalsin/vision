import { base64url, constantTimeEqual, fromBase64url, hmacSha256Base64url } from '../crypto.js';

/**
 * A short-lived grant for one document version on one share. Same HMAC shape as a playback grant,
 * with a `kind` playback grants do not carry, so the two tokens do not verify as each other.
 * The grant never contains a storage URL.
 */

const ID = /^[0-9A-HJKMNP-TV-Z]{26}$/;
const SUB = /^viewer:[0-9A-HJKMNP-TV-Z]{26}$/;
const EMAIL = /^[^\s@]+@[^\s@]+$/;
const MAX_TOKEN_LENGTH = 4096;

export interface DocumentGrantClaims {
  kind: 'document';
  sub: string;
  shareId: string;
  documentId: string;
  versionId: string;
  email: string;
  exp: number;
  watermark: boolean;
  download: boolean;
}

function isValid(value: {
  kind?: unknown;
  sub?: unknown;
  shareId?: unknown;
  documentId?: unknown;
  versionId?: unknown;
  email?: unknown;
  exp?: unknown;
  watermark?: unknown;
  download?: unknown;
}): value is DocumentGrantClaims {
  return (
    value.kind === 'document' &&
    typeof value.sub === 'string' &&
    SUB.test(value.sub) &&
    typeof value.shareId === 'string' &&
    ID.test(value.shareId) &&
    typeof value.documentId === 'string' &&
    ID.test(value.documentId) &&
    typeof value.versionId === 'string' &&
    ID.test(value.versionId) &&
    typeof value.email === 'string' &&
    EMAIL.test(value.email) &&
    value.email.length <= 254 &&
    typeof value.exp === 'number' &&
    Number.isFinite(value.exp) &&
    typeof value.watermark === 'boolean' &&
    typeof value.download === 'boolean'
  );
}

export async function signDocumentGrant(
  claims: DocumentGrantClaims,
  secret: string,
): Promise<string> {
  if (!isValid(claims)) throw new Error('invalid document grant claims');
  const payload = base64url(new TextEncoder().encode(JSON.stringify(claims)));
  return `${payload}.${await hmacSha256Base64url(secret, payload)}`;
}

export async function verifyDocumentGrant(
  token: string,
  secret: string,
  now: number,
): Promise<DocumentGrantClaims | null> {
  if (token.length === 0 || token.length > MAX_TOKEN_LENGTH) return null;
  const parts = token.split('.');
  const [payload, presented] = parts;
  if (parts.length !== 2 || !payload || !presented) return null;
  if (!constantTimeEqual(await hmacSha256Base64url(secret, payload), presented)) return null;
  const bytes = fromBase64url(payload);
  if (!bytes) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(new TextDecoder('utf-8', { fatal: true, ignoreBOM: false }).decode(bytes));
  } catch {
    return null;
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return null;
  const record = parsed as Record<string, unknown>;
  const candidate = {
    kind: record.kind,
    sub: record.sub,
    shareId: record.shareId,
    documentId: record.documentId,
    versionId: record.versionId,
    email: record.email,
    exp: record.exp,
    watermark: record.watermark,
    download: record.download,
  };
  if (!isValid(candidate)) return null;
  return now < candidate.exp ? candidate : null;
}
