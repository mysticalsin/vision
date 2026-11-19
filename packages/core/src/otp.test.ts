import { createHmac } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  OTP_MAX_ATTEMPTS,
  OTP_TTL_MS,
  generateCode,
  issueOtp,
  verifyOtp,
  type OtpDeps,
} from './otp.js';
import type { OtpChallenge, OtpScope, OtpStore } from './ports.js';

const PEPPER = 'test-pepper-0123456789abcdef0123456789abcdef';

class MemoryOtpStore implements OtpStore {
  readonly rows: OtpChallenge[] = [];
  create(c: OtpChallenge) {
    this.rows.push({ ...c });
    return Promise.resolve();
  }
  invalidateActive(scope: OtpScope, at: number) {
    for (const r of this.rows.filter((r) => inScope(r, scope) && r.consumedAt === null)) {
      r.consumedAt = at;
    }
    return Promise.resolve();
  }
  replaceActive(scope: OtpScope, challenge: OtpChallenge) {
    return this.invalidateActive(scope, challenge.createdAt).then(() => this.create(challenge));
  }
  findLatestActive(scope: OtpScope) {
    const open = this.rows.filter((r) => inScope(r, scope) && r.consumedAt === null);
    const latest = open.sort((a, b) => b.createdAt - a.createdAt).at(0);
    return Promise.resolve(latest ? { ...latest } : null);
  }
  incrementAttempts(id: string) {
    const row = this.rows.find((r) => r.id === id);
    if (!row) throw new Error('no such challenge');
    row.attempts += 1;
    return Promise.resolve(row.attempts);
  }
  consume(id: string, at: number) {
    const row = this.rows.find((r) => r.id === id);
    if (!row || row.consumedAt !== null || row.expiresAt <= at) return Promise.resolve(false);
    row.consumedAt = at;
    return Promise.resolve(true);
  }
}

describe('otp expiry and overlapped issue', () => {
  it('does not consume a code at the moment it expires', async () => {
    const { deps, store } = setup();
    await issueOtp(deps, staff);
    const row = store.rows[0]!;
    expect(await store.consume(row.id, row.expiresAt)).toBe(false);
    expect(row.consumedAt).toBeNull();
  });

  it('an issue that starts during another issue leaves one open code', async () => {
    const rows: OtpChallenge[] = [];
    let nested = false;
    const time = { now: 1_700_000_000_000 };
    const deps: OtpDeps = {
      clock: { now: () => time.now },
      pepper: PEPPER,
      otpStore: {
        create(challenge) {
          rows.push({ ...challenge });
          return Promise.resolve();
        },
        async invalidateActive(scope, at) {
          for (const row of rows) {
            if (
              row.purpose === scope.purpose &&
              row.email === scope.email &&
              row.shareId === scope.shareId &&
              row.consumedAt === null
            ) {
              row.consumedAt = at;
            }
          }
          if (!nested) {
            nested = true;
            time.now += 1000;
            await issueOtp(deps, staff);
          }
        },
        findLatestActive(scope) {
          const open = rows.filter(
            (row) =>
              row.purpose === scope.purpose &&
              row.email === scope.email &&
              row.shareId === scope.shareId &&
              row.consumedAt === null,
          );
          const latest = open.sort(
            (a, b) => b.createdAt - a.createdAt || (a.id < b.id ? 1 : -1),
          )[0];
          return Promise.resolve(latest ? { ...latest } : null);
        },
        incrementAttempts(id) {
          const row = rows.find((item) => item.id === id);
          if (!row) throw new Error('no such challenge');
          row.attempts += 1;
          return Promise.resolve(row.attempts);
        },
        consume(id, at) {
          const row = rows.find((item) => item.id === id);
          if (!row || row.consumedAt !== null || row.expiresAt <= at) return Promise.resolve(false);
          row.consumedAt = at;
          return Promise.resolve(true);
        },
        replaceActive(scope, challenge) {
          for (const row of rows) {
            if (
              row.purpose === scope.purpose &&
              row.email === scope.email &&
              row.shareId === scope.shareId &&
              row.consumedAt === null
            ) {
              row.consumedAt = challenge.createdAt;
            }
          }
          rows.push({ ...challenge });
          return Promise.resolve();
        },
      },
    };
    await issueOtp(deps, staff);
    expect(rows.filter((row) => row.consumedAt === null)).toHaveLength(1);
  });
});

function inScope(r: OtpScope, s: OtpScope): boolean {
  return r.purpose === s.purpose && r.email === s.email && r.shareId === s.shareId;
}

function setup(start = 1_700_000_000_000) {
  const store = new MemoryOtpStore();
  const time = { now: start };
  const deps: OtpDeps = { otpStore: store, clock: { now: () => time.now }, pepper: PEPPER };
  return { store, time, deps };
}

const staff = { purpose: 'staff', email: 'tony@mantu.com' } as const;

describe('generateCode', () => {
  it('produces 6 digits', () => {
    for (let i = 0; i < 200; i++) expect(generateCode()).toMatch(/^\d{6}$/);
  });

  it('keeps leading zeros', () => {
    expect(generateCode(() => 42)).toBe('000042');
  });

  it('rejects out-of-range samples instead of taking a modulo (no bias)', () => {
    // 2^32 is not a multiple of 10^6; samples at or above 4_294_000_000 would favour low codes.
    const samples = [4_294_967_295, 4_294_000_000, 4_293_999_999];
    let calls = 0;
    const code = generateCode(() => samples[calls++] ?? 0);
    expect(calls).toBe(3);
    expect(code).toBe(String(4_293_999_999 % 1_000_000).padStart(6, '0'));
  });
});

describe('issueOtp', () => {
  it('returns a 6-digit code and a challenge id', async () => {
    const { deps } = setup();
    const { code, challengeId } = await issueOtp(deps, staff);
    expect(code).toMatch(/^\d{6}$/);
    expect(challengeId).toMatch(/^[0-9A-HJKMNP-TV-Z]{26}$/);
  });

  it('stores an HMAC-SHA256 of purpose:email:shareId:code, never the code', async () => {
    const { deps, store } = setup();
    const { code } = await issueOtp(deps, {
      purpose: 'viewer',
      email: 'Ana@Client.com ',
      shareId: 'S1',
    });
    const row = store.rows[0]!;
    expect(row.codeHash).not.toBe(code);
    expect(JSON.stringify(row)).not.toContain(code);
    const expected = createHmac('sha256', PEPPER)
      .update(`viewer:ana@client.com:S1:${code}`)
      .digest('hex');
    expect(row.codeHash).toBe(expected);
    expect(row).toMatchObject({
      purpose: 'viewer',
      email: 'ana@client.com',
      shareId: 'S1',
      attempts: 0,
    });
  });

  it('uses an empty shareId segment when none is given', async () => {
    const { deps, store } = setup();
    const { code } = await issueOtp(deps, staff);
    const expected = createHmac('sha256', PEPPER)
      .update(`staff:tony@mantu.com::${code}`)
      .digest('hex');
    expect(store.rows[0]!.codeHash).toBe(expected);
    expect(store.rows[0]!.shareId).toBeNull();
  });

  it('expires 10 minutes after issue', async () => {
    const { deps, store, time } = setup();
    await issueOtp(deps, staff);
    expect(store.rows[0]!.createdAt).toBe(time.now);
    expect(store.rows[0]!.expiresAt).toBe(time.now + OTP_TTL_MS);
    expect(OTP_TTL_MS).toBe(600_000);
  });

  it('invalidates the previous challenge for the same purpose, email and share', async () => {
    const { deps, store, time } = setup();
    await issueOtp(deps, staff);
    time.now += 1000;
    const second = await issueOtp(deps, staff);
    expect(store.rows[0]!.consumedAt).toBe(time.now);
    expect(store.rows[1]!.consumedAt).toBeNull();
    // Only the newest code can be redeemed; the older one is no longer a candidate at all.
    expect(await verifyOtp(deps, { ...staff, code: second.code })).toBe('ok');
    expect(await verifyOtp(deps, { ...staff, code: second.code })).toBe('invalid');
  });

  it('leaves challenges of other emails, purposes and shares alone', async () => {
    const { deps, time } = setup();
    const other = await issueOtp(deps, { purpose: 'staff', email: 'other@mantu.com' });
    const viewer = await issueOtp(deps, {
      purpose: 'viewer',
      email: 'tony@mantu.com',
      shareId: 'S1',
    });
    const viewer2 = await issueOtp(deps, {
      purpose: 'viewer',
      email: 'tony@mantu.com',
      shareId: 'S2',
    });
    time.now += 1000;
    await issueOtp(deps, staff);
    expect(
      await verifyOtp(deps, { purpose: 'staff', email: 'other@mantu.com', code: other.code }),
    ).toBe('ok');
    expect(
      await verifyOtp(deps, {
        purpose: 'viewer',
        email: 'tony@mantu.com',
        shareId: 'S1',
        code: viewer.code,
      }),
    ).toBe('ok');
    expect(
      await verifyOtp(deps, {
        purpose: 'viewer',
        email: 'tony@mantu.com',
        shareId: 'S2',
        code: viewer2.code,
      }),
    ).toBe('ok');
  });
});

describe('verifyOtp', () => {
  it('accepts the right code, case-insensitively on email', async () => {
    const { deps } = setup();
    const { code } = await issueOtp(deps, staff);
    expect(await verifyOtp(deps, { ...staff, email: ' TONY@mantu.com', code })).toBe('ok');
  });

  it('does not accept a consumed code a second time', async () => {
    const { deps } = setup();
    const { code } = await issueOtp(deps, staff);
    expect(await verifyOtp(deps, { ...staff, code })).toBe('ok');
    expect(await verifyOtp(deps, { ...staff, code })).toBe('invalid');
  });

  it('lets exactly one of two concurrent verifications of the same code succeed', async () => {
    const { deps } = setup();
    const { code } = await issueOtp(deps, staff);
    const results = await Promise.all([
      verifyOtp(deps, { ...staff, code }),
      verifyOtp(deps, { ...staff, code }),
    ]);
    expect(results.filter((r) => r === 'ok')).toHaveLength(1);
    expect(results.filter((r) => r === 'invalid')).toHaveLength(1);
  });

  it('answers invalid (not expired or locked) when no challenge exists', async () => {
    const { deps } = setup();
    expect(await verifyOtp(deps, { ...staff, code: '123456' })).toBe('invalid');
  });

  it('answers invalid for a wrong code and keeps the challenge usable', async () => {
    const { deps } = setup();
    const { code } = await issueOtp(deps, staff);
    const wrong = code === '000000' ? '000001' : '000000';
    expect(await verifyOtp(deps, { ...staff, code: wrong })).toBe('invalid');
    expect(await verifyOtp(deps, { ...staff, code })).toBe('ok');
  });

  it('does not verify a code against another purpose, email or share', async () => {
    const { deps } = setup();
    const { code } = await issueOtp(deps, { purpose: 'viewer', email: 'a@x.com', shareId: 'S1' });
    expect(await verifyOtp(deps, { purpose: 'staff', email: 'a@x.com', code })).toBe('invalid');
    expect(
      await verifyOtp(deps, { purpose: 'viewer', email: 'b@x.com', shareId: 'S1', code }),
    ).toBe('invalid');
    expect(
      await verifyOtp(deps, { purpose: 'viewer', email: 'a@x.com', shareId: 'S2', code }),
    ).toBe('invalid');
  });

  it('does not verify with a different pepper', async () => {
    const { deps } = setup();
    const { code } = await issueOtp(deps, staff);
    expect(await verifyOtp({ ...deps, pepper: PEPPER + 'x' }, { ...staff, code })).toBe('invalid');
  });

  it('locks after 5 wrong attempts and then refuses even the correct code', async () => {
    const { deps } = setup();
    const { code } = await issueOtp(deps, staff);
    const wrong = code === '000000' ? '000001' : '000000';
    const results: string[] = [];
    for (let i = 0; i < OTP_MAX_ATTEMPTS; i++)
      results.push(await verifyOtp(deps, { ...staff, code: wrong }));
    expect(results).toEqual(['invalid', 'invalid', 'invalid', 'invalid', 'locked']);
    expect(await verifyOtp(deps, { ...staff, code })).toBe('locked');
    expect(await verifyOtp(deps, { ...staff, code })).toBe('locked');
  });

  it('counts the attempt before comparing, so the 5th attempt can still succeed', async () => {
    const { deps, store } = setup();
    const { code } = await issueOtp(deps, staff);
    const wrong = code === '000000' ? '000001' : '000000';
    for (let i = 0; i < 4; i++) await verifyOtp(deps, { ...staff, code: wrong });
    expect(await verifyOtp(deps, { ...staff, code })).toBe('ok');
    expect(store.rows[0]!.attempts).toBe(5);
  });

  it('expires after 10 minutes, even with the right code', async () => {
    const { deps, time } = setup();
    const { code } = await issueOtp(deps, staff);
    time.now += OTP_TTL_MS - 1;
    expect(await verifyOtp(deps, { ...staff, code })).toBe('ok');

    const again = await issueOtp(deps, staff);
    time.now += OTP_TTL_MS;
    expect(await verifyOtp(deps, { ...staff, code: again.code })).toBe('expired');
  });

  it('issues a fresh working code after a lock', async () => {
    const { deps, time } = setup();
    const first = await issueOtp(deps, staff);
    const wrong = first.code === '000000' ? '000001' : '000000';
    for (let i = 0; i < OTP_MAX_ATTEMPTS; i++) await verifyOtp(deps, { ...staff, code: wrong });
    time.now += 1000;
    const second = await issueOtp(deps, staff);
    expect(await verifyOtp(deps, { ...staff, code: second.code })).toBe('ok');
  });
});
