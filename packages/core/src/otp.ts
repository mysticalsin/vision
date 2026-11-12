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
 * Any open challenge in the same purpose/email/share slot is invalidated first, so only the newest
 * code works. (Two concurrent issues can briefly leave two open; verify always uses the newest.)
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
  await deps.otpStore.replaceActive(scope, challenge);
  return { code, challengeId: challenge.id };
}

/**
 * Checks a code against the newest open challenge in its slot.
 * 'invalid' covers "no challenge" too, but 'expired' and 'locked' exist only when a challenge was
 * issued for that email. HTTP callers MUST collapse all three failures into one external error;
 * returning them separately would let anyone probe which emails were sent a code.
 * The attempt is counted before the comparison; the 5th wrong attempt locks the challenge,
 * after which even the correct code gets 'locked'. A correct code is consumed atomically.
 */
export async function verifyOtp(
  deps: OtpDeps,
  req: OtpRequest & { code: string },
): Promise<VerifyResult> {
  const scope = scopeOf(req);
  const challenge = await deps.otpStore.findLatestActive(scope);
  if (!challenge) return 'invalid';

  const now = deps.clock.now();
  if (challenge.expiresAt <= now) return 'expired';
  if (challenge.attempts >= OTP_MAX_ATTEMPTS) return 'locked';

  const attempts = await deps.otpStore.incrementAttempts(challenge.id);
  if (attempts > OTP_MAX_ATTEMPTS) return 'locked';

  const candidate = await hashCode(deps.pepper, scope, req.code);
  if (!constantTimeEqual(candidate, challenge.codeHash)) {
    return attempts >= OTP_MAX_ATTEMPTS ? 'locked' : 'invalid';
  }
  // Lost the race to a concurrent verification of the same code: treat as already used.
  return (await deps.otpStore.consume(challenge.id, now)) ? 'ok' : 'invalid';
}
