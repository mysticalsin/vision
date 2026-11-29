import { describe, expect, it } from 'vitest';
import { AppError } from './errors.js';
import {
  OTP_EMAIL_LIMIT,
  OTP_IP_LIMIT,
  OTP_RATE_WINDOW_MS,
  OTP_VERIFY_IP_LIMIT,
  enforceConnectionTestLimit,
  enforceKnowledgeUploadLimit,
  enforceOtpRequestLimits,
  enforceOtpVerifyLimit,
  enforcePlaybackGrantLimit,
  enforcePrivacyEraseLimit,
  enforcePrivacyExportLimit,
  enforceSearchLimit,
  enforceShareCreateLimit,
  SEARCH_PER_MINUTE,
  SHARE_CREATE_PER_HOUR,
  enforceViewerOtpRequestLimits,
  viewerSendAllowed,
  VIEWER_SEND_CEILING,
  ipBucket,
} from './rate-limit.js';
import type { RateLimiter } from './ports.js';

describe('ipBucket', () => {
  it('truncates IPv4 to its /24', () => {
    expect(ipBucket('203.0.113.77')).toBe('203.0.113.0/24');
  });

  it('truncates IPv6 to its /48, expanding "::"', () => {
    expect(ipBucket('2001:db8:abcd:12::1')).toBe('2001:db8:abcd::/48');
    expect(ipBucket('2001:0DB8:ABCD:0012:0000:0000:0000:0001')).toBe('2001:db8:abcd::/48');
    expect(ipBucket('::1')).toBe('0:0:0::/48');
  });

  it('treats IPv4-mapped IPv6 as IPv4', () => {
    expect(ipBucket('::ffff:203.0.113.77')).toBe('203.0.113.0/24');
    expect(ipBucket('::ffff:cb00:714d')).toBe('203.0.113.0/24');
    expect(ipBucket('::FFFF:7F00:1')).toBe('127.0.0.0/24');
  });

  it('falls back to a single shared bucket for missing or malformed addresses', () => {
    expect(ipBucket(undefined)).toBe('unknown');
    expect(ipBucket('')).toBe('unknown');
    expect(ipBucket('not-an-ip')).toBe('unknown');
    expect(ipBucket('999.1.1.1')).toBe('unknown');
  });
});

describe('enforceOtpRequestLimits', () => {
  function recorder(deny: (key: string) => boolean = () => false) {
    const hits: { key: string; limit: number; windowMs: number }[] = [];
    const limiter: RateLimiter = {
      hit: (key, limit, windowMs) => {
        hits.push({ key, limit, windowMs });
        return Promise.resolve(
          deny(key) ? { allowed: false, retryAfterMs: 1234 } : { allowed: true, retryAfterMs: 0 },
        );
      },
    };
    return { hits, limiter };
  }

  it('uses 5 per 15 minutes per email and 20 per 15 minutes per IP /24', () => {
    expect([OTP_EMAIL_LIMIT, OTP_IP_LIMIT, OTP_RATE_WINDOW_MS]).toEqual([5, 20, 900_000]);
  });

  it('hits a normalized email key and an IP bucket key', async () => {
    const { hits, limiter } = recorder();
    await enforceOtpRequestLimits(limiter, {
      email: ' Sam.Staff@Example.invalid',
      ip: '203.0.113.77',
    });
    expect(hits).toEqual([
      { key: 'otp:email:sam.staff@example.invalid', limit: 5, windowMs: 900_000 },
      { key: 'otp:ip:203.0.113.0/24', limit: 20, windowMs: 900_000 },
    ]);
  });

  it('throws rate_limited with retryAfterMs when the email key is denied', async () => {
    const { limiter } = recorder((k) => k.startsWith('otp:email:'));
    const err = await enforceOtpRequestLimits(limiter, { email: 'a@b.com', ip: '1.2.3.4' }).catch(
      (e: unknown) => e,
    );
    expect(err).toBeInstanceOf(AppError);
    expect(err).toMatchObject({
      code: 'rate_limited',
      status: 429,
      details: { retryAfterMs: 1234 },
    });
  });

  it('throws rate_limited when only the IP key is denied', async () => {
    const { limiter } = recorder((k) => k.startsWith('otp:ip:'));
    await expect(
      enforceOtpRequestLimits(limiter, { email: 'a@b.com', ip: '1.2.3.4' }),
    ).rejects.toMatchObject({
      code: 'rate_limited',
    });
  });
});

describe('enforceViewerOtpRequestLimits', () => {
  function limiter(deny: (key: string) => boolean = () => false) {
    const hits: { key: string; limit: number; windowMs: number }[] = [];
    const l: RateLimiter = {
      hit: (key, limit, windowMs) => {
        hits.push({ key, limit, windowMs });
        return Promise.resolve(
          deny(key) ? { allowed: false, retryAfterMs: 5000 } : { allowed: true, retryAfterMs: 0 },
        );
      },
    };
    return { l, hits };
  }

  it('counts 5/15min per (screening, email) and 20/15min per network, apart from staff buckets', async () => {
    const { l, hits } = limiter();
    await enforceViewerOtpRequestLimits(l, {
      shareKey: 'SHARE1',
      email: ' Jane@Client.com ',
      ip: '203.0.113.9',
    });
    expect(hits).toEqual([
      {
        key: 'otp:viewer:SHARE1:jane@client.com',
        limit: OTP_EMAIL_LIMIT,
        windowMs: OTP_RATE_WINDOW_MS,
      },
      { key: 'otp:viewer-ip:203.0.113.0/24', limit: OTP_IP_LIMIT, windowMs: OTP_RATE_WINDOW_MS },
    ]);
  });

  it('throws rate_limited when either bucket is denied', async () => {
    for (const prefix of ['otp:viewer:', 'otp:viewer-ip:']) {
      const { l } = limiter((k) => k.startsWith(prefix));
      await expect(
        enforceViewerOtpRequestLimits(l, { shareKey: 'S', email: 'a@b.com', ip: '1.2.3.4' }),
      ).rejects.toMatchObject({ code: 'rate_limited', details: { retryAfterMs: 5000 } });
    }
  });
});

describe('enforceOtpVerifyLimit', () => {
  it('counts 50/15min per network, in a separate bucket for staff and for viewers', async () => {
    const seen: unknown[] = [];
    const l: RateLimiter = {
      hit: (key, limit, windowMs) => {
        seen.push({ key, limit, windowMs });
        return Promise.resolve({ allowed: true, retryAfterMs: 0 });
      },
    };
    await enforceOtpVerifyLimit(l, { scope: 'staff', ip: '203.0.113.9' });
    await enforceOtpVerifyLimit(l, { scope: 'viewer', ip: '203.0.113.9' });
    expect(OTP_VERIFY_IP_LIMIT).toBe(50);
    expect(seen).toEqual([
      { key: 'otp:verify-ip:staff:203.0.113.0/24', limit: 50, windowMs: OTP_RATE_WINDOW_MS },
      { key: 'otp:verify-ip:viewer:203.0.113.0/24', limit: 50, windowMs: OTP_RATE_WINDOW_MS },
    ]);
  });

  it('throws rate_limited with the retry delay when denied', async () => {
    const l: RateLimiter = { hit: () => Promise.resolve({ allowed: false, retryAfterMs: 777 }) };
    const err = await enforceOtpVerifyLimit(l, { scope: 'viewer', ip: undefined }).catch(
      (e: unknown) => e,
    );
    expect(err).toBeInstanceOf(AppError);
    expect(err).toMatchObject({
      code: 'rate_limited',
      status: 429,
      details: { retryAfterMs: 777 },
    });
  });
});

describe('viewerSendAllowed', () => {
  it('counts 200 emails per screening per hour and reports the verdict', async () => {
    const seen: unknown[] = [];
    const l: RateLimiter = {
      hit: (key, limit, windowMs) => {
        seen.push({ key, limit, windowMs });
        return Promise.resolve({ allowed: seen.length < 2, retryAfterMs: 0 });
      },
    };
    expect(await viewerSendAllowed(l, 'SHARE1')).toBe(true);
    expect(await viewerSendAllowed(l, 'SHARE1')).toBe(false);
    expect(seen[0]).toEqual({
      key: 'viewer:sends:SHARE1',
      limit: VIEWER_SEND_CEILING,
      windowMs: 3_600_000,
    });
    expect(VIEWER_SEND_CEILING).toBe(200);
  });
});

describe('per-user limits', () => {
  const recording = (allowed: boolean) => {
    const seen: unknown[] = [];
    const l: RateLimiter = {
      hit: (key, limit, windowMs) => {
        seen.push({ key, limit, windowMs });
        return Promise.resolve({ allowed, retryAfterMs: allowed ? 0 : 4321 });
      },
    };
    return { l, seen };
  };

  it('counts 30 screenings per hour and 60 searches per minute, per user', async () => {
    const { l, seen } = recording(true);
    await enforceShareCreateLimit(l, 'U1');
    await enforceSearchLimit(l, 'U1');
    expect([SHARE_CREATE_PER_HOUR, SEARCH_PER_MINUTE]).toEqual([30, 60]);
    expect(seen).toEqual([
      { key: 'shares:create:U1', limit: 30, windowMs: 3_600_000 },
      { key: 'search:user:U1', limit: 60, windowMs: 60_000 },
    ]);
  });

  it('throws rate_limited with the retry delay when denied', async () => {
    const { l } = recording(false);
    for (const enforce of [
      enforceShareCreateLimit,
      enforceSearchLimit,
      enforceConnectionTestLimit,
      enforceKnowledgeUploadLimit,
      enforcePrivacyExportLimit,
      enforcePrivacyEraseLimit,
      enforcePlaybackGrantLimit,
    ]) {
      await expect(enforce(l, 'U1')).rejects.toMatchObject({
        code: 'rate_limited',
        status: 429,
        details: { retryAfterMs: 4321 },
      });
    }
  });

  it('uses the search budget for tests, uploads and grants, and the screening budget for privacy', async () => {
    const { l, seen } = recording(true);
    await enforceConnectionTestLimit(l, 'U1');
    await enforceKnowledgeUploadLimit(l, 'U1');
    await enforcePrivacyExportLimit(l, 'U1');
    await enforcePrivacyEraseLimit(l, 'U1');
    await enforcePlaybackGrantLimit(l, 'user:U1');
    await enforcePlaybackGrantLimit(l, 'viewer:V1');
    expect(seen).toEqual([
      { key: 'connections:test:U1', limit: SEARCH_PER_MINUTE, windowMs: 60_000 },
      { key: 'knowledge:upload:U1', limit: SEARCH_PER_MINUTE, windowMs: 60_000 },
      { key: 'privacy:export:U1', limit: SHARE_CREATE_PER_HOUR, windowMs: 3_600_000 },
      { key: 'privacy:erase:U1', limit: SHARE_CREATE_PER_HOUR, windowMs: 3_600_000 },
      { key: 'playback:grant:user:U1', limit: SEARCH_PER_MINUTE, windowMs: 60_000 },
      { key: 'playback:grant:viewer:V1', limit: SEARCH_PER_MINUTE, windowMs: 60_000 },
    ]);
  });
});
