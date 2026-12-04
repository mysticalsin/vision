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
import { newId } from './ids.js';

const PEPPER = 'test-pepper-0123456789abcdef0123456789abcdef';

/** Resolves once `size` callers are waiting, so those calls overlap instead of running one by one. */
function releaseTogether(size: number): () => Promise<void> {
  let queued: Array<() => void> = [];
  return () =>
    new Promise((resolve) => {
      queued.push(resolve);
      if (queued.length === size) {
        const ready = queued;
        queued = [];
        for (const go of ready) go();
      }
    });
}

/**
 * `split` holds invalidate and insert apart until every caller in the burst has arrived, the way two
 * separate D1 statements overlap. Sequential tests leave it unset, and those writes stay synchronous.
 */
class MemoryOtpStore implements OtpStore {
  readonly rows: OtpChallenge[] = [];
  constructor(
    private readonly split?: {
      invalidate: () => Promise<void>;
      create: () => Promise<void>;
    },
  ) {}
  create(c: OtpChallenge) {
    const write = () => {
      this.rows.push({ ...c });
      return Promise.resolve();
    };
    const wait = this.split?.create();
    return wait ? wait.then(write) : write();
  }
  invalidateActive(scope: OtpScope, at: number) {
    const write = () => {
      for (const r of this.rows.filter((r) => inScope(r, scope) && r.consumedAt === null)) {
        r.consumedAt = at;
      }
      return Promise.resolve();
    };
    const wait = this.split?.invalidate();
    return wait ? wait.then(write) : write();
  }
  replaceActive(challenge: OtpChallenge) {
    for (const row of this.rows) {
      if (inScope(row, challenge) && row.consumedAt === null) row.consumedAt = challenge.createdAt;
    }
    this.rows.push({ ...challenge });
    return Promise.resolve();
  }
  findLatestActive(scope: OtpScope) {
    const open = this.rows.filter((r) => inScope(r, scope) && r.consumedAt === null);
    const latest = open.sort((a, b) => b.createdAt - a.createdAt).at(0);
    return Promise.resolve(latest ? { ...latest } : null);
  }
  findActive(scope: OtpScope) {
    return Promise.resolve(
      this.rows
        .filter((row) => inScope(row, scope) && row.consumedAt === null)
        .sort((a, b) => b.createdAt - a.createdAt || (a.id < b.id ? 1 : a.id > b.id ? -1 : 0))
        .map((row) => ({ ...row })),
    );
  }
  incrementAttempts(id: string) {
    const row = this.rows.find((r) => r.id === id);
    if (!row) throw new Error('no such challenge');
    row.attempts += 1;
    return Promise.resolve(row.attempts);
  }
  incrementOpenAttempts(scope: OtpScope, now: number) {
    const bumped: { id: string; attempts: number; codeHash: string }[] = [];
    for (const row of this.rows) {
      if (inScope(row, scope) && row.consumedAt === null && row.expiresAt > now) {
        row.attempts += 1;
        bumped.push({ id: row.id, attempts: row.attempts, codeHash: row.codeHash });
      }
    }
    return Promise.resolve(bumped);
  }
  consume(id: string, at: number) {
    const row = this.rows.find((r) => r.id === id);
    if (!row || row.consumedAt !== null) return Promise.resolve(false);
    row.consumedAt = at;
    return Promise.resolve(true);
  }
  consumeOpen(scope: OtpScope, matchedIds: readonly string[], at: number) {
    const matched = new Set(matchedIds);
    const still = this.rows.some(
      (row) => matched.has(row.id) && inScope(row, scope) && row.consumedAt === null,
    );
    if (!still) return Promise.resolve([]);
    const consumed: string[] = [];
    for (const row of this.rows) {
      if (inScope(row, scope) && row.consumedAt === null) {
        row.consumedAt = at;
        consumed.push(row.id);
      }
    }
    return Promise.resolve(consumed);
  }
}

function inScope(r: OtpScope, s: OtpScope): boolean {
  return r.purpose === s.purpose && r.email === s.email && r.shareId === s.shareId;
}

const slotEmail = 'ada@example.invalid';
const slot = { purpose: 'staff' as const, email: slotEmail };

function digest(code: string, email = slotEmail): string {
  return createHmac('sha256', PEPPER).update(`staff:${email}::${code}`).digest('hex');
}

/** Inserts an open staff challenge for `code`. `createdAt` rises with each row so the newest is obvious. */
function plant(
  store: MemoryOtpStore,
  code: string,
  overrides: Partial<OtpChallenge> = {},
): Promise<void> {
  const createdAt = 1_700_000_000_000 + store.rows.length;
  return store.create({
    id: newId(createdAt),
    purpose: 'staff',
    email: slotEmail,
    shareId: null,
    codeHash: digest(code),
    attempts: 0,
    expiresAt: createdAt + OTP_TTL_MS,
    consumedAt: null,
    createdAt,
    ...overrides,
  });
}

function setup(start = 1_700_000_000_000) {
  const store = new MemoryOtpStore();
  const time = { now: start };
  const deps: OtpDeps = { otpStore: store, clock: { now: () => time.now }, pepper: PEPPER };
  return { store, time, deps };
}

const staff = { purpose: 'staff', email: 'sam.staff@example.invalid' } as const;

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
      .update(`staff:sam.staff@example.invalid::${code}`)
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
      email: 'sam.staff@example.invalid',
      shareId: 'S1',
    });
    const viewer2 = await issueOtp(deps, {
      purpose: 'viewer',
      email: 'sam.staff@example.invalid',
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
        email: 'sam.staff@example.invalid',
        shareId: 'S1',
        code: viewer.code,
      }),
    ).toBe('ok');
    expect(
      await verifyOtp(deps, {
        purpose: 'viewer',
        email: 'sam.staff@example.invalid',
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
    expect(await verifyOtp(deps, { ...staff, email: ' SAM.STAFF@example.invalid', code })).toBe(
      'ok',
    );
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

describe('one open code per slot', () => {
  it('lets exactly one code from a parallel issue verify, then none of them', async () => {
    const burst = 6;
    const store = new MemoryOtpStore({
      invalidate: releaseTogether(burst),
      create: releaseTogether(burst),
    });
    const { deps } = setup();
    const raced: OtpDeps = { ...deps, otpStore: store };
    const issued = await Promise.all(Array.from({ length: burst }, () => issueOtp(raced, slot)));
    const open = store.rows.filter((row) => row.consumedAt === null);
    const scope = { ...slot, shareId: null };
    const signedIn: string[] = [];
    while (signedIn.length < issued.length) {
      const latest = await store.findLatestActive(scope);
      if (!latest) break;
      const code = issued.find((item) => digest(item.code) === latest.codeHash)?.code;
      if (!code) break;
      const result = await verifyOtp(raced, { ...slot, code });
      if (result !== 'ok') break;
      signedIn.push(code);
    }
    expect({ open: open.length, signedIn: signedIn.length }).toEqual({ open: 1, signedIn: 1 });
    const again: string[] = [];
    for (const item of issued) again.push(await verifyOtp(raced, { ...slot, code: item.code }));
    expect(again.every((result) => result !== 'ok')).toBe(true);
  });

  it('does not give a fresh budget to a newer row when an older open row is already locked', async () => {
    const { deps, store } = setup();
    await plant(store, '111111', { attempts: OTP_MAX_ATTEMPTS });
    await plant(store, '222222');
    expect(await verifyOtp(deps, { ...slot, code: '222222' })).toBe('locked');
    expect(await verifyOtp(deps, { ...slot, code: '111111' })).toBe('locked');
  });

  it('spends one slot budget when a wrong code hits several open rows', async () => {
    const { deps, store } = setup();
    await plant(store, '333333', { attempts: OTP_MAX_ATTEMPTS - 1 });
    await plant(store, '444444');
    expect(await verifyOtp(deps, { ...slot, code: '000000' })).toBe('locked');
    expect(await verifyOtp(deps, { ...slot, code: '333333' })).toBe('locked');
    expect(await verifyOtp(deps, { ...slot, code: '444444' })).toBe('locked');
  });

  it('accepts an older open code on the last attempt and retires the newer row', async () => {
    const { deps, store } = setup();
    await plant(store, '555555');
    await plant(store, '666666');
    for (let i = 0; i < OTP_MAX_ATTEMPTS - 1; i++) {
      expect(await verifyOtp(deps, { ...slot, code: '000000' })).toBe('invalid');
    }
    expect(await verifyOtp(deps, { ...slot, code: '555555' })).toBe('ok');
    expect(await verifyOtp(deps, { ...slot, code: '666666' })).not.toBe('ok');
    expect(await verifyOtp(deps, { ...slot, code: '555555' })).not.toBe('ok');
  });

  it('locks every open code after 5 wrong attempts', async () => {
    const { deps, store } = setup();
    await plant(store, '777777');
    await plant(store, '888888');
    const results: string[] = [];
    for (let i = 0; i < OTP_MAX_ATTEMPTS; i++) {
      results.push(await verifyOtp(deps, { ...slot, code: '000000' }));
    }
    expect(results).toEqual(['invalid', 'invalid', 'invalid', 'invalid', 'locked']);
    expect(await verifyOtp(deps, { ...slot, code: '777777' })).toBe('locked');
    expect(await verifyOtp(deps, { ...slot, code: '888888' })).toBe('locked');
  });
});
