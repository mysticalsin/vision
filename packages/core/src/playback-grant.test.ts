import { createHmac } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { base64url } from './crypto.js';
import {
  NATIVE_GRANT_MAX_SECONDS,
  NATIVE_GRANT_SLACK_SECONDS,
  nativeGrantTtlSeconds,
  signGrant,
  verifyGrant,
  type GrantClaims,
} from './playback-grant.js';

const SECRET = 'test-playback-secret-0123456789abcdef0123456789';
const NOW = 1_700_000_000_000;
const ID = (c: string) => c.repeat(26);

const claims: GrantClaims = {
  sub: `user:${ID('A')}`,
  videoId: ID('B'),
  versionId: ID('C'),
  exp: NOW + 300_000,
};

const encode = (value: unknown) =>
  base64url(new TextEncoder().encode(typeof value === 'string' ? value : JSON.stringify(value)));

describe('playback grants', () => {
  it('round-trips the claims', async () => {
    const token = await signGrant(claims, SECRET);
    expect(token).toMatch(/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/);
    expect(await verifyGrant(token, SECRET, NOW)).toEqual(claims);
  });

  it('carries an optional shareId for viewers', async () => {
    const viewer = { ...claims, sub: `viewer:${ID('D')}`, shareId: ID('E') };
    expect(await verifyGrant(await signGrant(viewer, SECRET), SECRET, NOW)).toEqual(viewer);
  });

  it('round-trips a landing:{ULID} playback grant', async () => {
    const landing: GrantClaims = { ...claims, sub: `landing:${ID('G')}` };
    const token = await signGrant(landing, SECRET);
    expect(await verifyGrant(token, SECRET, NOW)).toEqual(landing);
  });

  it('round-trips a public:{shareId} playback grant', async () => {
    const opened: GrantClaims = { ...claims, sub: `public:${ID('H')}`, shareId: ID('H') };
    expect(await verifyGrant(await signGrant(opened, SECRET), SECRET, NOW)).toEqual(opened);
  });

  it('rejects an expired grant, including exactly at exp', async () => {
    const token = await signGrant(claims, SECRET);
    expect(await verifyGrant(token, SECRET, claims.exp - 1)).not.toBeNull();
    expect(await verifyGrant(token, SECRET, claims.exp)).toBeNull();
    expect(await verifyGrant(token, SECRET, claims.exp + 1)).toBeNull();
  });

  it('rejects a wrong secret and a tampered payload or signature', async () => {
    const token = await signGrant(claims, SECRET);
    expect(await verifyGrant(token, `${SECRET}x`, NOW)).toBeNull();
    const [payload = '', sig = ''] = token.split('.');
    const other = encode({ ...claims, videoId: ID('F') });
    expect(await verifyGrant(`${other}.${sig}`, SECRET, NOW)).toBeNull();
    expect(await verifyGrant(`${payload}.${sig.slice(0, -2)}AA`, SECRET, NOW)).toBeNull();
  });

  it('rejects malformed tokens', async () => {
    for (const bad of ['', '.', 'a', 'a.b.c', `${'x'.repeat(5000)}.y`, '..']) {
      expect(await verifyGrant(bad, SECRET, NOW), bad).toBeNull();
    }
  });

  it('refuses to sign invalid claims', async () => {
    const bad = [
      { ...claims, sub: 'root' },
      { ...claims, sub: 'landing:bad' },
      { ...claims, sub: `user:../${ID('A')}` },
      { ...claims, videoId: '../etc/passwd' },
      { ...claims, versionId: 7 },
      { ...claims, exp: Number.NaN },
      { ...claims, shareId: 5 },
    ];
    for (const c of bad) {
      await expect(signGrant(c as unknown as GrantClaims, SECRET)).rejects.toThrow();
    }
  });

  it('rejects a correctly signed payload whose claims are invalid', async () => {
    const forged = (c: unknown) => {
      const payload = encode(c);
      const sig = createHmac('sha256', SECRET).update(payload).digest('base64url');
      return `${payload}.${sig}`;
    };
    expect(await verifyGrant(forged(claims), SECRET, NOW)).toEqual(claims);
    expect(await verifyGrant(forged({ ...claims, videoId: '../x' }), SECRET, NOW)).toBeNull();
    expect(await verifyGrant(forged({ ...claims, sub: 'admin' }), SECRET, NOW)).toBeNull();
    expect(await verifyGrant(forged({ ...claims, sub: 'landing:bad' }), SECRET, NOW)).toBeNull();
    expect(await verifyGrant(forged({ ...claims, exp: '9' }), SECRET, NOW)).toBeNull();
    expect(await verifyGrant(forged([claims]), SECRET, NOW)).toBeNull();
    expect(await verifyGrant(forged('not json'), SECRET, NOW)).toBeNull();
  });
});

describe('nativeGrantTtlSeconds', () => {
  it('is the video length plus 30 minutes, rounded up', () => {
    expect(nativeGrantTtlSeconds(600_500)).toBe(601 + 1800);
    expect(nativeGrantTtlSeconds(null)).toBe(1800);
  });

  it('never exceeds 4 hours, however long the video claims to be', () => {
    expect(nativeGrantTtlSeconds(3 * 3600 * 1000)).toBe(3 * 3600 + 1800);
    expect(nativeGrantTtlSeconds(4 * 3600 * 1000)).toBe(4 * 3600);
    expect(nativeGrantTtlSeconds(10 * 3600 * 1000)).toBe(4 * 3600);
  });

  it('pins both bounds: 30 minutes of slack, and 4 hours', () => {
    expect(NATIVE_GRANT_SLACK_SECONDS).toBe(30 * 60);
    expect(NATIVE_GRANT_MAX_SECONDS).toBe(4 * 60 * 60);
    expect(nativeGrantTtlSeconds(0)).toBe(NATIVE_GRANT_SLACK_SECONDS);
    expect(nativeGrantTtlSeconds(-1)).toBe(NATIVE_GRANT_SLACK_SECONDS);
    expect(nativeGrantTtlSeconds(-10 * 3600 * 1000)).toBe(NATIVE_GRANT_SLACK_SECONDS);
    expect(nativeGrantTtlSeconds(Number.NaN)).toBe(NATIVE_GRANT_SLACK_SECONDS);
    const atCap = (NATIVE_GRANT_MAX_SECONDS - NATIVE_GRANT_SLACK_SECONDS) * 1000;
    expect(nativeGrantTtlSeconds(atCap)).toBe(NATIVE_GRANT_MAX_SECONDS);
    expect(nativeGrantTtlSeconds(atCap + 1)).toBe(NATIVE_GRANT_MAX_SECONDS);
  });
});
