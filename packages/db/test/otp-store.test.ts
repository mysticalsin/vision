import { env } from 'cloudflare:test';
import { beforeEach, describe, expect, it } from 'vitest';
import { issueOtp, verifyOtp, type OtpChallenge, type OtpDeps } from '@vision/core';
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
    email: 'tony@mantu.com',
    shareId: null,
    codeHash: 'a'.repeat(64),
    attempts: 0,
    expiresAt: time.now + 600_000,
    consumedAt: null,
    createdAt: time.now,
    ...overrides,
  };
}

const staffScope = { purpose: 'staff', email: 'tony@mantu.com', shareId: null } as const;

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
      (await store.findLatestActive({ purpose: 'viewer', email: 'tony@mantu.com', shareId }))?.id,
    ).toBe('01TESTCHALLENGE00000000000B');
    expect(
      await store.findLatestActive({ purpose: 'viewer', email: 'tony@mantu.com', shareId: null }),
    ).toBeNull();
    expect(
      await store.findLatestActive({ purpose: 'staff', email: 'tony@mantu.com', shareId }),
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
      await store.findLatestActive({ purpose: 'viewer', email: 'tony@mantu.com', shareId }),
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

  it('consume refuses a challenge at or after expiresAt', async () => {
    const c = challenge({ expiresAt: time.now });
    await store.create(c);
    expect(await store.consume(c.id, time.now)).toBe(false);
    const row = await env.DB.prepare('SELECT consumed_at FROM otp_challenges WHERE id = ?')
      .bind(c.id)
      .first<{ consumed_at: number | null }>();
    expect(row?.consumed_at).toBeNull();
  });

  it('replaceActive leaves the newest code as the only open one', async () => {
    const first = challenge();
    const second = challenge({ createdAt: time.now + 1 });
    await store.replaceActive(staffScope, first);
    await store.replaceActive(staffScope, second);
    const open = await env.DB.prepare(
      'SELECT id FROM otp_challenges WHERE consumed_at IS NULL',
    ).all<{
      id: string;
    }>();
    expect(open.results.map((row) => row.id)).toEqual([second.id]);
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
