import { env } from 'cloudflare:test';
import { beforeEach, describe, expect, it } from 'vitest';
import {
  OTP_MAX_ATTEMPTS,
  hmacSha256Hex,
  issueOtp,
  verifyOtp,
  type OtpChallenge,
  type OtpDeps,
} from '@vision/core';
import {
  createDb,
  createOtpStore,
  isForeignKeyViolation,
  shares,
  users,
  type Db,
} from '../src/index.js';

const db: Db = createDb(env.DB);
const store = createOtpStore(db);

const time = { now: 1_700_000_000_000 };
const deps: OtpDeps = {
  otpStore: store,
  clock: { now: () => time.now },
  pepper: 'test-pepper-0123456789abcdef0123456789abcdef',
};

beforeEach(async () => {
  time.now = 1_700_000_000_000;
  await env.DB.batch(
    ['otp_challenges', 'shares', 'users'].map((t) => env.DB.prepare(`DELETE FROM ${t}`)),
  );
});

async function seedShare(): Promise<string> {
  const owner = await users.create(db, {
    email: 'owner@mantu.com',
    role: 'member',
    createdAt: time.now,
  });
  const share = await shares.create(db, {
    tokenHash: `hash-${Math.random()}`,
    createdBy: owner.id,
    expiresAt: null,
    createdAt: time.now,
  });
  return share.id;
}

let seq = 0;
function challenge(overrides: Partial<OtpChallenge> = {}): OtpChallenge {
  seq += 1;
  return {
    id: `01TESTCHALLENGE${String(seq).padStart(11, '0')}`,
    purpose: 'staff',
    email: 'sam.staff@example.invalid',
    shareId: null,
    codeHash: 'a'.repeat(64),
    attempts: 0,
    expiresAt: time.now + 600_000,
    consumedAt: null,
    createdAt: time.now,
    ...overrides,
  };
}

const staffScope = { purpose: 'staff', email: 'sam.staff@example.invalid', shareId: null } as const;

describe('createOtpStore', () => {
  it('round-trips a challenge', async () => {
    const c = challenge();
    await store.create(c);
    expect(await store.findLatestActive(staffScope)).toEqual(c);
  });

  it('returns null when nothing is open in the scope', async () => {
    expect(await store.findLatestActive(staffScope)).toBeNull();
  });

  it('scopes by purpose, email and shareId (null is its own scope)', async () => {
    const shareId = await seedShare();
    await store.create(challenge({ id: '01TESTCHALLENGE00000000000A' }));
    await store.create(
      challenge({ id: '01TESTCHALLENGE00000000000B', purpose: 'viewer', shareId }),
    );
    await store.create(challenge({ id: '01TESTCHALLENGE00000000000C', email: 'other@mantu.com' }));
    expect((await store.findLatestActive(staffScope))?.id).toBe('01TESTCHALLENGE00000000000A');
    expect(
      (
        await store.findLatestActive({
          purpose: 'viewer',
          email: 'sam.staff@example.invalid',
          shareId,
        })
      )?.id,
    ).toBe('01TESTCHALLENGE00000000000B');
    expect(
      await store.findLatestActive({
        purpose: 'viewer',
        email: 'sam.staff@example.invalid',
        shareId: null,
      }),
    ).toBeNull();
    expect(
      await store.findLatestActive({
        purpose: 'staff',
        email: 'sam.staff@example.invalid',
        shareId,
      }),
    ).toBeNull();
  });

  it('finds the newest open challenge, including expired ones', async () => {
    await store.create(
      challenge({ id: '01TESTCHALLENGE00000000000A', createdAt: 1000, expiresAt: 2000 }),
    );
    await store.create(
      challenge({ id: '01TESTCHALLENGE00000000000B', createdAt: 3000, expiresAt: 4000 }),
    );
    expect((await store.findLatestActive(staffScope))?.id).toBe('01TESTCHALLENGE00000000000B');
  });

  it('invalidateActive consumes open challenges in the scope only', async () => {
    const shareId = await seedShare();
    await store.create(challenge({ id: '01TESTCHALLENGE00000000000A' }));
    await store.create(
      challenge({ id: '01TESTCHALLENGE00000000000B', purpose: 'viewer', shareId }),
    );
    await store.invalidateActive(staffScope, time.now + 5);
    expect(await store.findLatestActive(staffScope)).toBeNull();
    expect(
      await store.findLatestActive({
        purpose: 'viewer',
        email: 'sam.staff@example.invalid',
        shareId,
      }),
    ).not.toBeNull();
    const row = await env.DB.prepare('SELECT consumed_at FROM otp_challenges WHERE id = ?')
      .bind('01TESTCHALLENGE00000000000A')
      .first<{ consumed_at: number }>();
    expect(row?.consumed_at).toBe(time.now + 5);
  });

  it('invalidateActive keeps the original consumed_at of already-consumed rows', async () => {
    await store.create(challenge({ id: '01TESTCHALLENGE00000000000A', consumedAt: 111 }));
    await store.invalidateActive(staffScope, 999);
    const row = await env.DB.prepare('SELECT consumed_at FROM otp_challenges').first<{
      consumed_at: number;
    }>();
    expect(row?.consumed_at).toBe(111);
  });

  it('incrementAttempts returns the new total, atomically', async () => {
    const c = challenge();
    await store.create(c);
    expect(await store.incrementAttempts(c.id)).toBe(1);
    expect(await store.incrementAttempts(c.id)).toBe(2);
    const totals = await Promise.all(
      Array.from({ length: 8 }, () => store.incrementAttempts(c.id)),
    );
    expect([...totals].sort((a, b) => a - b)).toEqual([3, 4, 5, 6, 7, 8, 9, 10]);
  });

  it('incrementAttempts rejects an unknown challenge', async () => {
    await expect(store.incrementAttempts('01NOSUCHCHALLENGE00000000')).rejects.toThrow(
      /no such challenge/i,
    );
  });

  it('consume succeeds once, even when raced', async () => {
    const c = challenge();
    await store.create(c);
    const results = await Promise.all([
      store.consume(c.id, time.now),
      store.consume(c.id, time.now),
    ]);
    expect(results.filter(Boolean)).toHaveLength(1);
    expect(await store.consume(c.id, time.now)).toBe(false);
    expect(await store.findLatestActive(staffScope)).toBeNull();
  });

  it('cannot consume a challenge that was invalidated', async () => {
    const c = challenge();
    await store.create(c);
    await store.invalidateActive(staffScope, time.now);
    expect(await store.consume(c.id, time.now)).toBe(false);
  });

  it('enforces the share foreign key', async () => {
    const err = await store
      .create(challenge({ purpose: 'viewer', shareId: 'NOSUCHSHARE' }))
      .catch((e: unknown) => e);
    expect(isForeignKeyViolation(err)).toBe(true);
  });
});

describe('issueOtp/verifyOtp over D1', () => {
  it('verifies, locks, expires and replaces, end to end', async () => {
    const shareId = await seedShare();
    const viewer = { purpose: 'viewer', email: 'Pat@Client.com', shareId } as const;

    const first = await issueOtp(deps, viewer);
    expect(await verifyOtp(deps, { ...viewer, code: first.code })).toBe('ok');
    expect(await verifyOtp(deps, { ...viewer, code: first.code })).toBe('invalid');

    const second = await issueOtp(deps, viewer);
    const wrong = second.code === '000000' ? '000001' : '000000';
    for (let i = 0; i < 4; i++)
      expect(await verifyOtp(deps, { ...viewer, code: wrong })).toBe('invalid');
    expect(await verifyOtp(deps, { ...viewer, code: wrong })).toBe('locked');
    expect(await verifyOtp(deps, { ...viewer, code: second.code })).toBe('locked');

    time.now += 1000;
    const third = await issueOtp(deps, viewer);
    time.now += 600_000;
    expect(await verifyOtp(deps, { ...viewer, code: third.code })).toBe('expired');

    const stored = await env.DB.prepare('SELECT code_hash FROM otp_challenges').all<{
      code_hash: string;
    }>();
    for (const r of stored.results) expect(r.code_hash).toMatch(/^[0-9a-f]{64}$/);
  });
});

const slotEmail = 'ada@example.invalid';
const slot = { purpose: 'staff' as const, email: slotEmail };

function hashFor(code: string): Promise<string> {
  return hmacSha256Hex(deps.pepper, `staff:${slotEmail}::${code}`);
}

async function openCount(): Promise<number> {
  const row = await env.DB.prepare(
    'SELECT count(*) AS n FROM otp_challenges WHERE consumed_at IS NULL',
  ).first<{ n: number }>();
  return row?.n ?? 0;
}

describe('parallel issue and the shared attempt cap over D1', () => {
  it('lets exactly one code from a parallel issue verify, then none of them', async () => {
    const burst = 6;
    const issued = await Promise.all(Array.from({ length: burst }, () => issueOtp(deps, slot)));
    const open = await openCount();
    const known = await Promise.all(
      issued.map(async (item) => ({ code: item.code, hash: await hashFor(item.code) })),
    );
    const scope = { ...slot, shareId: null };
    const signedIn: string[] = [];
    while (signedIn.length < issued.length) {
      const latest = await store.findLatestActive(scope);
      if (!latest) break;
      const code = known.find((item) => item.hash === latest.codeHash)?.code;
      if (!code) break;
      const result = await verifyOtp(deps, { ...slot, code });
      if (result !== 'ok') break;
      signedIn.push(code);
    }
    expect({ open, signedIn: signedIn.length }).toEqual({ open: 1, signedIn: 1 });
    const again: string[] = [];
    for (const item of issued) again.push(await verifyOtp(deps, { ...slot, code: item.code }));
    expect(again.every((result) => result !== 'ok')).toBe(true);
  });

  it('does not give a fresh budget to a newer row when an older open row is already locked', async () => {
    await store.create(
      challenge({
        email: slotEmail,
        codeHash: await hashFor('111111'),
        attempts: OTP_MAX_ATTEMPTS,
        createdAt: time.now,
      }),
    );
    await store.create(
      challenge({
        email: slotEmail,
        codeHash: await hashFor('222222'),
        createdAt: time.now + 1,
      }),
    );
    expect(await verifyOtp(deps, { ...slot, code: '222222' })).toBe('locked');
    expect(await verifyOtp(deps, { ...slot, code: '111111' })).toBe('locked');
  });

  it('spends one slot budget when a wrong code hits several open rows', async () => {
    await store.create(
      challenge({
        email: slotEmail,
        codeHash: await hashFor('333333'),
        attempts: OTP_MAX_ATTEMPTS - 1,
        createdAt: time.now,
      }),
    );
    await store.create(
      challenge({
        email: slotEmail,
        codeHash: await hashFor('444444'),
        createdAt: time.now + 1,
      }),
    );
    expect(await verifyOtp(deps, { ...slot, code: '000000' })).toBe('locked');
    expect(await verifyOtp(deps, { ...slot, code: '333333' })).toBe('locked');
    expect(await verifyOtp(deps, { ...slot, code: '444444' })).toBe('locked');
  });

  it('accepts an older open code on the last attempt and retires the newer row', async () => {
    await store.create(
      challenge({
        email: slotEmail,
        codeHash: await hashFor('555555'),
        createdAt: time.now,
      }),
    );
    await store.create(
      challenge({
        email: slotEmail,
        codeHash: await hashFor('666666'),
        createdAt: time.now + 1,
      }),
    );
    for (let i = 0; i < OTP_MAX_ATTEMPTS - 1; i++) {
      expect(await verifyOtp(deps, { ...slot, code: '000000' })).toBe('invalid');
    }
    expect(await verifyOtp(deps, { ...slot, code: '555555' })).toBe('ok');
    expect(await verifyOtp(deps, { ...slot, code: '666666' })).not.toBe('ok');
    expect(await verifyOtp(deps, { ...slot, code: '555555' })).not.toBe('ok');
  });
});

describe('replaceActive and consumeOpen', () => {
  const ada = { purpose: 'staff' as const, email: slotEmail, shareId: null };

  it('replaceActive leaves the previous code consumed and one row open', async () => {
    const first = challenge({ email: slotEmail, id: '01TESTCHALLENGE00000000000A' });
    const second = challenge({
      email: slotEmail,
      id: '01TESTCHALLENGE00000000000B',
      createdAt: time.now + 1,
    });
    await store.replaceActive(first);
    await store.replaceActive(second);
    expect(await openCount()).toBe(1);
    expect((await store.findLatestActive(ada))?.id).toBe(second.id);
    const spent = await env.DB.prepare('SELECT consumed_at FROM otp_challenges WHERE id = ?')
      .bind(first.id)
      .first<{ consumed_at: number }>();
    expect(spent?.consumed_at).toBe(second.createdAt);
  });

  it('consumeOpen retires every open row when the matched one is still open', async () => {
    const older = challenge({ email: slotEmail, id: '01TESTCHALLENGE00000000000A' });
    const newer = challenge({
      email: slotEmail,
      id: '01TESTCHALLENGE00000000000B',
      createdAt: time.now + 1,
    });
    const other = challenge({
      email: 'bea@example.invalid',
      id: '01TESTCHALLENGE00000000000C',
    });
    await store.create(older);
    await store.create(newer);
    await store.create(other);
    const consumed = await store.consumeOpen(ada, [older.id], time.now + 5);
    expect(consumed.sort()).toEqual([older.id, newer.id].sort());
    expect(await store.findLatestActive(ada)).toBeNull();
    expect((await store.findLatestActive({ ...ada, email: 'bea@example.invalid' }))?.id).toBe(
      other.id,
    );
  });

  it('consumeOpen does not spend a later code when the matched row is already consumed', async () => {
    const spent = challenge({
      email: slotEmail,
      id: '01TESTCHALLENGE00000000000A',
      consumedAt: 1,
    });
    const fresh = challenge({
      email: slotEmail,
      id: '01TESTCHALLENGE00000000000B',
      createdAt: time.now + 1,
    });
    await store.create(spent);
    await store.create(fresh);
    expect(await store.consumeOpen(ada, [spent.id], time.now + 5)).toEqual([]);
    expect((await store.findLatestActive(ada))?.id).toBe(fresh.id);
  });
});
