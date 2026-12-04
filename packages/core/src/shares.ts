import { base64url, fromBase64url, randomToken, sha256Hex } from './crypto.js';
import { clipFilename } from './knowledge/filename.js';
import { AppError } from './errors.js';
import { normalizeEmail } from './ids.js';
import { buyerShareVisible, type RightsAudience } from './rooms.js';
import type { ShareExpiry } from './schemas/share.js';

const DAY_MS = 86_400_000;
export const SHARE_MAX_EXPIRY_YEARS = 5;
export const SHARE_TITLE_MAX = 200;

export type ShareState = 'active' | 'expired' | 'revoked';

/**
 * The one definition of a share's state, for the staff API and the public viewer alike:
 * revoked beats expired, and a share with `expiresAt = T` is expired from `now = T` on.
 */
export function shareState(
  share: { expiresAt: number | null; revokedAt: number | null },
  now: number,
): ShareState {
  if (share.revokedAt !== null) return 'revoked';
  if (share.expiresAt !== null && now >= share.expiresAt) return 'expired';
  return 'active';
}

/** Epoch ms of the expiry a request asks for (null = never). A custom date must be in the future and within five years. */
export function resolveExpiry(expiry: ShareExpiry, now: number): number | null {
  switch (expiry.kind) {
    case 'never':
      return null;
    case 'days':
      return now + expiry.days * DAY_MS;
    case 'date': {
      const cap = new Date(now);
      cap.setUTCFullYear(cap.getUTCFullYear() + SHARE_MAX_EXPIRY_YEARS);
      const message =
        expiry.at <= now
          ? 'Expiry date must be in the future'
          : expiry.at > cap.getTime()
            ? `Expiry date must be within ${SHARE_MAX_EXPIRY_YEARS} years`
            : null;
      if (message) {
        throw new AppError('validation', 'Invalid request body', {
          issues: [{ path: 'expiry.at', message }],
        });
      }
      return expiry.at;
    }
  }
}

/** First non-blank video title, plus " + N more" for the others; at most 200 characters (the first title is cut to fit). */
export function defaultShareTitle(titles: readonly string[]): string {
  const named = titles.map((title) => title.trim()).filter((title) => title !== '');
  const [first = 'Screening', ...rest] = named;
  const suffix = rest.length > 0 ? ` + ${rest.length} more` : '';
  return clipFilename(first, SHARE_TITLE_MAX - suffix.length) + suffix;
}

export interface ShareTitleItem {
  title: string;
  audience?: RightsAudience | null;
}

/**
 * The title a buyer is shown. A title the sender typed is kept. A title Vision generated from the
 * video names is rebuilt from the videos the buyer may still see, so an internal story is not named
 * and "+ N more" matches the videos on the page. The stored screening title is a separate record.
 */
export function buyerFacingShareTitle(
  stored: string | null,
  items: readonly ShareTitleItem[],
): string | null {
  if (stored === null || stored !== defaultShareTitle(items.map((item) => item.title))) {
    return stored;
  }
  return defaultShareTitle(
    items.filter((item) => buyerShareVisible(item.audience)).map((item) => item.title),
  );
}

const unique = <T>(items: readonly T[]): T[] => [...new Set(items)];

/**
 * Drops repeated video ids and repeated (normalised) recipients from a raw create body, keeping the first
 * occurrence order, so the schema's limits count distinct entries. Anything it does not understand is passed
 * through for the schema to reject.
 */
export function normalizeShareBodyInput(raw: unknown): unknown {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return raw;
  const body: Record<string, unknown> = { ...raw };
  if (Array.isArray(body.videoIds)) body.videoIds = unique(body.videoIds);
  if (Array.isArray(body.recipients)) {
    body.recipients = unique(
      body.recipients.map((r: unknown) => (typeof r === 'string' ? normalizeEmail(r) : r)),
    );
  }
  return body;
}

/** A fresh 128-bit share token (base64url) and its SHA-256 hex, the only form that is stored. */
export async function newShareToken(): Promise<{ token: string; tokenHash: string }> {
  const token = randomToken(16);
  return { token, tokenHash: await sha256Hex(token) };
}

// ---------------------------------------------------------------- the stored link

const enc = new TextEncoder();

async function linkKey(secret: string) {
  // The secret is a string of at least 32 characters: hash it to the 256 bits AES-GCM wants.
  const bytes = await crypto.subtle.digest('SHA-256', enc.encode(secret));
  return crypto.subtle.importKey('raw', bytes, { name: 'AES-GCM' }, false, ['encrypt', 'decrypt']);
}

/** AES-GCM of a share token for storage: `base64url(iv).base64url(ciphertext)`, a fresh random 12-byte IV each time. */
export async function encryptShareToken(secret: string, token: string): Promise<string> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const cipher = new Uint8Array(
    await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, await linkKey(secret), enc.encode(token)),
  );
  return `${base64url(iv)}.${base64url(cipher)}`;
}

/** The token behind `encryptShareToken`, or null when the value is malformed or was sealed with another key. */
export async function decryptShareToken(secret: string, sealed: string): Promise<string | null> {
  const [ivText, cipherText, extra] = sealed.split('.');
  const iv = ivText ? fromBase64url(ivText) : null;
  const cipher = cipherText ? fromBase64url(cipherText) : null;
  if (extra !== undefined || !iv || iv.length !== 12 || !cipher) return null;
  try {
    const plain = await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: new Uint8Array(iv) },
      await linkKey(secret),
      new Uint8Array(cipher),
    );
    return new TextDecoder().decode(new Uint8Array(plain));
  } catch {
    return null;
  }
}
