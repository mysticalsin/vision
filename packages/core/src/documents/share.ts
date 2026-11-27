const DAY_MS = 24 * 60 * 60 * 1000;

/** A document link lasts at least five minutes and at most 366 days. */
export const DOCUMENT_SHARE_MIN_MS = 5 * 60 * 1000;
export const DOCUMENT_SHARE_MAX_MS = 366 * DAY_MS;

export function documentExpiryAllowed(expiresAt: number, now: number): boolean {
  if (!Number.isSafeInteger(expiresAt) || !Number.isSafeInteger(now)) return false;
  const delta = expiresAt - now;
  return delta >= DOCUMENT_SHARE_MIN_MS && delta <= DOCUMENT_SHARE_MAX_MS;
}
