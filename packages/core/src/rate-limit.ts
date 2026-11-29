import { AppError } from './errors.js';
import { normalizeEmail } from './ids.js';
import type { RateLimiter } from './ports.js';

export const OTP_RATE_WINDOW_MS = 15 * 60 * 1000;
/** OTP requests per window per email address. */
export const OTP_EMAIL_LIMIT = 5;
/** OTP requests per window per client network (IPv4 /24, IPv6 /48). */
export const OTP_IP_LIMIT = 20;

const UNKNOWN = 'unknown';

function ipv4Bucket(ip: string): string | null {
  const parts = ip.split('.');
  if (parts.length !== 4) return null;
  const octets = parts.map((p) => (/^\d{1,3}$/.test(p) ? Number(p) : NaN));
  if (octets.some((o) => !(o >= 0 && o <= 255))) return null;
  return `${octets[0]}.${octets[1]}.${octets[2]}.0/24`;
}

/** `::ffff:7f00:1` is the same address as `::ffff:127.0.0.1`. */
function mappedIpv4(ip: string): string | null {
  const dotted = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/i.exec(ip);
  if (dotted?.[1]) return dotted[1];
  const hex = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/i.exec(ip);
  if (!hex?.[1] || !hex[2]) return null;
  const hi = Number.parseInt(hex[1], 16);
  const lo = Number.parseInt(hex[2], 16);
  return `${(hi >> 8) & 255}.${hi & 255}.${(lo >> 8) & 255}.${lo & 255}`;
}

function ipv6Bucket(ip: string): string | null {
  const sides = ip.split('::');
  if (sides.length > 2) return null;
  const head = sides[0] ? sides[0].split(':') : [];
  const tail = sides.length === 2 && sides[1] ? sides[1].split(':') : [];
  const missing = 8 - head.length - tail.length;
  if (sides.length === 1 ? missing !== 0 : missing < 1) return null;
  const groups = [...head, ...Array<string>(sides.length === 2 ? missing : 0).fill('0'), ...tail];
  if (groups.some((g) => !/^[0-9a-f]{1,4}$/i.test(g))) return null;
  const [a, b, c] = groups.map((g) => parseInt(g, 16).toString(16));
  return `${a}:${b}:${c}::/48`;
}

/**
 * Rate-limit bucket for a client address: IPv4 /24 or IPv6 /48 (IPv4-mapped IPv6 counts as IPv4).
 * Missing or unparseable input shares one 'unknown' bucket rather than bypassing the limit.
 */
export function ipBucket(ip: string | undefined): string {
  const value = (ip ?? '').trim();
  if (!value) return UNKNOWN;
  const mapped = mappedIpv4(value);
  return (mapped ? ipv4Bucket(mapped) : null) ?? ipv4Bucket(value) ?? ipv6Bucket(value) ?? UNKNOWN;
}

/**
 * Counts one OTP request against the per-email and per-network limits.
 * Throws AppError('rate_limited') carrying the longest `retryAfterMs` when either is exceeded.
 */
export async function enforceOtpRequestLimits(
  limiter: RateLimiter,
  req: { email: string; ip: string | undefined },
): Promise<void> {
  const results = await Promise.all([
    limiter.hit(`otp:email:${normalizeEmail(req.email)}`, OTP_EMAIL_LIMIT, OTP_RATE_WINDOW_MS),
    limiter.hit(`otp:ip:${ipBucket(req.ip)}`, OTP_IP_LIMIT, OTP_RATE_WINDOW_MS),
  ]);
  throwIfDenied(results);
}

/** OTP code checks per window per client network, across staff and viewer verification alike. */
export const OTP_VERIFY_IP_LIMIT = 50;

function throwIfDenied(results: readonly { allowed: boolean; retryAfterMs: number }[]): void {
  const denied = results.filter((r) => !r.allowed);
  if (denied.length > 0) {
    const retryAfterMs = Math.max(...denied.map((r) => r.retryAfterMs));
    throw new AppError('rate_limited', 'Too many requests', { retryAfterMs });
  }
}

/**
 * Counts one viewer code request against the per-(screening, email) and per-network limits. `shareKey` is the
 * share id, or for a token that names no live screening a stand-in derived from the token hash, so a dead link
 * is rate limited exactly like a live one. Viewer and staff requests use separate network buckets: a burst of
 * customer requests must not lock staff out of signing in.
 */
export async function enforceViewerOtpRequestLimits(
  limiter: RateLimiter,
  req: { shareKey: string; email: string; ip: string | undefined },
): Promise<void> {
  throwIfDenied(
    await Promise.all([
      limiter.hit(
        `otp:viewer:${req.shareKey}:${normalizeEmail(req.email)}`,
        OTP_EMAIL_LIMIT,
        OTP_RATE_WINDOW_MS,
      ),
      limiter.hit(`otp:viewer-ip:${ipBucket(req.ip)}`, OTP_IP_LIMIT, OTP_RATE_WINDOW_MS),
    ]),
  );
}

/**
 * Counts one code check against the per-network limit, bounding how many guesses one network can make across all
 * emails. Staff and viewer checks have separate buckets: junk sent to a public screening endpoint from a shared
 * office network must never block staff sign-in (nor the reverse). Callers run it before the code is looked at,
 * so every attempt counts.
 */
export async function enforceOtpVerifyLimit(
  limiter: RateLimiter,
  req: { scope: 'staff' | 'viewer'; ip: string | undefined },
): Promise<void> {
  throwIfDenied([
    await limiter.hit(
      `otp:verify-ip:${req.scope}:${ipBucket(req.ip)}`,
      OTP_VERIFY_IP_LIMIT,
      OTP_RATE_WINDOW_MS,
    ),
  ]);
}

/** Emails (codes and forward notices) one screening may cause per hour, however many addresses are used. */
export const VIEWER_SEND_CEILING = 200;
const HOUR_MS = 60 * 60 * 1000;

/**
 * Whether one more email for this screening may go out. A false answer means skip the send silently (the HTTP
 * answer stays the same); it bounds mail volume and cost an attacker can cause through one public link.
 */
export async function viewerSendAllowed(limiter: RateLimiter, shareId: string): Promise<boolean> {
  return (await limiter.hit(`viewer:sends:${shareId}`, VIEWER_SEND_CEILING, HOUR_MS)).allowed;
}

/** Screenings one staff member may create per hour: each can mail up to 50 people, so this bounds mail volume. */
export const SHARE_CREATE_PER_HOUR = 30;
/** Library searches one staff member may run per minute: each one costs an embedding call. */
export const SEARCH_PER_MINUTE = 60;

async function enforceUserLimit(
  limiter: RateLimiter,
  key: string,
  limit: number,
  windowMs: number,
): Promise<void> {
  throwIfDenied([await limiter.hit(key, limit, windowMs)]);
}

/** Counts one screening creation against the user's hourly limit; throws `rate_limited` (429) beyond it. */
export function enforceShareCreateLimit(limiter: RateLimiter, userId: string): Promise<void> {
  return enforceUserLimit(limiter, `shares:create:${userId}`, SHARE_CREATE_PER_HOUR, HOUR_MS);
}

/** Counts one library search against the user's per-minute limit; throws `rate_limited` (429) beyond it. */
export function enforceSearchLimit(limiter: RateLimiter, userId: string): Promise<void> {
  return enforceUserLimit(limiter, `search:user:${userId}`, SEARCH_PER_MINUTE, 60_000);
}

/** Counts one connection test. Same count and window as a library search; throws `rate_limited` beyond it. */
export function enforceConnectionTestLimit(limiter: RateLimiter, userId: string): Promise<void> {
  return enforceUserLimit(limiter, `connections:test:${userId}`, SEARCH_PER_MINUTE, 60_000);
}

/** Counts one knowledge upload. Same count and window as a library search; throws `rate_limited` beyond it. */
export function enforceKnowledgeUploadLimit(limiter: RateLimiter, userId: string): Promise<void> {
  return enforceUserLimit(limiter, `knowledge:upload:${userId}`, SEARCH_PER_MINUTE, 60_000);
}

/** Counts one privacy export. Same count and window as creating a screening; throws `rate_limited` beyond it. */
export function enforcePrivacyExportLimit(limiter: RateLimiter, userId: string): Promise<void> {
  return enforceUserLimit(limiter, `privacy:export:${userId}`, SHARE_CREATE_PER_HOUR, HOUR_MS);
}

/** Counts one privacy erase. Same count and window as creating a screening; throws `rate_limited` beyond it. */
export function enforcePrivacyEraseLimit(limiter: RateLimiter, userId: string): Promise<void> {
  return enforceUserLimit(limiter, `privacy:erase:${userId}`, SHARE_CREATE_PER_HOUR, HOUR_MS);
}

/**
 * Counts one playback-grant mint for `subject` (`user:{id}` or `viewer:{id}`).
 * Same count and window as a library search; throws `rate_limited` beyond it.
 */
export function enforcePlaybackGrantLimit(limiter: RateLimiter, subject: string): Promise<void> {
  return enforceUserLimit(limiter, `playback:grant:${subject}`, SEARCH_PER_MINUTE, 60_000);
}
