import { constantTimeEqual, hmacSha256Hex } from './crypto.js';
import { newId, normalizeEmail } from './ids.js';
import type { Clock, OtpChallenge, OtpPurpose, OtpScope, OtpStore } from './ports.js';

export const OTP_TTL_MS = 10 * 60 * 1000;
export const OTP_MAX_ATTEMPTS = 5;

export interface OtpDeps {
  otpStore: OtpStore;
  clock: Clock;
  /** Server-side secret (OTP_PEPPER) mixed into every stored hash. */
  pepper: string;
}

export type VerifyResult = 'ok' | 'invalid' | 'expired' | 'locked';

interface OtpRequest {
  purpose: OtpPurpose;
  email: string;
  shareId?: string | undefined;
}

const CODE_SPACE = 1_000_000;
// Largest multiple of CODE_SPACE that fits in 32 bits; samples at or above it are redrawn.
const SAMPLE_LIMIT = Math.floor(2 ** 32 / CODE_SPACE) * CODE_SPACE;

function randomUint32(): number {
  return crypto.getRandomValues(new Uint32Array(1))[0] ?? 0;
}

/** Uniform 6-digit code (leading zeros kept). Rejection sampling avoids modulo bias. */
export function generateCode(next: () => number = randomUint32): string {
  let n = next();
  while (n >= SAMPLE_LIMIT) n = next();
  return String(n % CODE_SPACE).padStart(6, '0');
}

function scopeOf(req: OtpRequest): OtpScope {
  return { purpose: req.purpose, email: normalizeEmail(req.email), shareId: req.shareId ?? null };
}

function hashCode(pepper: string, scope: OtpScope, code: string): Promise<string> {
  return hmacSha256Hex(pepper, `${scope.purpose}:${scope.email}:${scope.shareId ?? ''}:${code}`);
}

/**
 * Creates a challenge and returns the plain code for the caller to email; only its HMAC is stored.
 * The open challenge in the same purpose/email/share slot is invalidated in the same write as the
 * insert, so the slot has at most one open code.
 */
export async function issueOtp(
  deps: OtpDeps,
  req: OtpRequest,
): Promise<{ code: string; challengeId: string }> {
  const scope = scopeOf(req);
  const now = deps.clock.now();
  const code = generateCode();
  const challenge: OtpChallenge = {
    ...scope,
    id: newId(now),
    codeHash: await hashCode(deps.pepper, scope, code),
    attempts: 0,
    expiresAt: now + OTP_TTL_MS,
    consumedAt: null,
    createdAt: now,
  };
  await deps.otpStore.replaceActive(challenge);
  return { code, challengeId: challenge.id };
}

/**
 * Checks a code against every open challenge for that purpose, email and share.
 * 'invalid' covers "no challenge" too, but 'expired' and 'locked' exist only when a challenge was
 * issued for that email. HTTP callers MUST collapse all three failures into one external error;
 * returning them separately would let anyone probe which emails were sent a code.
 * One attempt is counted on every open, unexpired row before the comparison, so a burst of rows
 * shares a single budget. The 5th wrong attempt locks the slot, after which even the correct code
 * gets 'locked'. A correct code consumes every open row in the slot. Comparison is constant time.
 */
export async function verifyOtp(
  deps: OtpDeps,
  req: OtpRequest & { code: string },
): Promise<VerifyResult> {
  const scope = scopeOf(req);
  const open = await deps.otpStore.findActive(scope);
  if (open.length === 0) return 'invalid';

  const now = deps.clock.now();
  const live = open.filter((row) => row.expiresAt > now);
  if (live.length === 0) return 'expired';
  if (live.some((row) => row.attempts >= OTP_MAX_ATTEMPTS)) return 'locked';

  const bumped = await deps.otpStore.incrementOpenAttempts(scope, now);
  if (bumped.length === 0) return 'invalid';
  const attempts = bumped.reduce((max, row) => (row.attempts > max ? row.attempts : max), 0);
  if (attempts > OTP_MAX_ATTEMPTS) return 'locked';

  const candidate = await hashCode(deps.pepper, scope, req.code);
  const matchedIds: string[] = [];
  for (const row of bumped) {
    // Every open hash is compared. constantTimeEqual does not stop on the first difference.
    if (constantTimeEqual(candidate, row.codeHash)) matchedIds.push(row.id);
  }
  if (matchedIds.length === 0) return attempts >= OTP_MAX_ATTEMPTS ? 'locked' : 'invalid';

  // Lost the race when the matching row was consumed first: treat it as already used.
  const consumed = new Set(await deps.otpStore.consumeOpen(scope, matchedIds, now));
  return matchedIds.some((id) => consumed.has(id)) ? 'ok' : 'invalid';
}
