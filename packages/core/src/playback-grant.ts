import { base64url, constantTimeEqual, fromBase64url, hmacSha256Base64url } from './crypto.js';

/**
 * Short-lived playback grants. A grant lets its holder fetch the HLS manifests and segments of one video
 * version through the Worker; it never reveals a storage URL. Staff, email-gated viewers, fully
 * public screenings, and published personalized landing pages use the same format (`sub` says who
 * it was issued to), so one set of play routes serves all of them and landing grants remain
 * revocable per landing page.
 *
 * Format: base64url(JSON claims) + '.' + base64url(HMAC-SHA256(payload part)).
 */

const ID = /^[0-9A-HJKMNP-TV-Z]{26}$/;
const SUB = /^(user|viewer|landing|public):[0-9A-HJKMNP-TV-Z]{26}$/;
const MAX_TOKEN_LENGTH = 2048;

export interface GrantClaims {
  /** `user:{userId}` (staff), `viewer:{viewerId}` (email-gated screening), `public:{shareId}` (fully public screening), or `landing:{landingId}` (published personalized landing page). */
  sub: string;
  videoId: string;
  /** The published version the grant was issued for. */
  versionId: string;
  /** The Screening the grant was issued under (email-gated viewers and public links). */
  shareId?: string;
  /** Expiry, epoch milliseconds. */
  exp: number;
}

function isValid(c: {
  sub: unknown;
  videoId: unknown;
  versionId: unknown;
  shareId?: unknown;
  exp: unknown;
}): c is GrantClaims {
  return (
    typeof c.sub === 'string' &&
    SUB.test(c.sub) &&
    typeof c.videoId === 'string' &&
    ID.test(c.videoId) &&
    typeof c.versionId === 'string' &&
    ID.test(c.versionId) &&
    (c.shareId === undefined || (typeof c.shareId === 'string' && ID.test(c.shareId))) &&
    typeof c.exp === 'number' &&
    Number.isFinite(c.exp)
  );
}

export async function signGrant(claims: GrantClaims, secret: string): Promise<string> {
  if (!isValid(claims)) throw new Error('invalid playback grant claims');
  const payload = base64url(
    new TextEncoder().encode(
      JSON.stringify({
        sub: claims.sub,
        videoId: claims.videoId,
        versionId: claims.versionId,
        ...(claims.shareId === undefined ? {} : { shareId: claims.shareId }),
        exp: claims.exp,
      }),
    ),
  );
  return `${payload}.${await hmacSha256Base64url(secret, payload)}`;
}

function parseClaims(payload: string): GrantClaims | null {
  const bytes = fromBase64url(payload);
  if (!bytes) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(new TextDecoder('utf-8', { fatal: true, ignoreBOM: false }).decode(bytes));
  } catch {
    return null;
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return null;
  const { sub, videoId, versionId, shareId, exp } = parsed as Record<string, unknown>;
  const candidate = { sub, videoId, versionId, shareId, exp };
  if (!isValid(candidate)) return null;
  return {
    sub: candidate.sub,
    videoId: candidate.videoId,
    versionId: candidate.versionId,
    ...(candidate.shareId === undefined ? {} : { shareId: candidate.shareId }),
    exp: candidate.exp,
  };
}

/**
 * The claims of a genuine, unexpired grant, otherwise null (malformed, tampered, wrong secret or expired:
 * callers answer all of them the same way). The signature is checked in constant time before any claim is read.
 */
export async function verifyGrant(
  token: string,
  secret: string,
  now: number,
): Promise<GrantClaims | null> {
  if (token.length === 0 || token.length > MAX_TOKEN_LENGTH) return null;
  const parts = token.split('.');
  const [payload, presented] = parts;
  if (parts.length !== 2 || !payload || !presented) return null;
  if (!constantTimeEqual(await hmacSha256Base64url(secret, payload), presented)) return null;
  const claims = parseClaims(payload);
  return claims && now < claims.exp ? claims : null;
}

/** A native HLS player cannot refresh its grant, so it gets the video's length plus this much slack... */
export const NATIVE_GRANT_SLACK_SECONDS = 30 * 60;
/** ...but never more than this, whatever the video's length: `native` is a client-chosen flag. */
export const NATIVE_GRANT_MAX_SECONDS = 4 * 60 * 60;

/** Lifetime of a native-HLS grant: video length + 30 minutes, capped at 4 hours. A missing or negative length is no length. */
export function nativeGrantTtlSeconds(durationMs: number | null): number {
  const lengthMs =
    durationMs !== null && Number.isFinite(durationMs) && durationMs > 0 ? durationMs : 0;
  return Math.min(
    Math.ceil(lengthMs / 1000) + NATIVE_GRANT_SLACK_SECONDS,
    NATIVE_GRANT_MAX_SECONDS,
  );
}
