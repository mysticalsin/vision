import { describe, expect, it } from 'vitest';
import { ACTIONS, assertCan, can, type Action, type Role } from './authz.js';
import { AppError } from './errors.js';

const MEMBER_ALLOWED: readonly Action[] = [
  'video.read_published',
  'share.create',
  'share.read_own',
  'share.revoke_own',
];

describe('ACTIONS', () => {
  it('lists every policy action', () => {
    expect([...ACTIONS].sort()).toEqual(
      [
        'video.read_published',
        'video.read_unpublished',
        'video.write',
        'source.read',
        'source.write',
        'taxonomy.write',
        'user.manage',
        'share.create',
        'share.read_own',
        'share.read_all',
        'share.revoke_own',
        'share.revoke_any',
        'audit.read',
        'privacy.manage',
        'settings.write',
        'proposal.create',
        'proposal.read',
        'proposal.export',
        'proposal.share',
        'proposal.approve_price',
        'outcomes.record',
        'winloss.read',
        'access.review',
      ].sort(),
    );
  });
});

describe('can', () => {
  const cases = ACTIONS.flatMap((action) =>
    (['admin', 'member'] as const).map((role) => ({
      role,
      action,
      expected: role === 'admin' || MEMBER_ALLOWED.includes(action),
    })),
  );

  it.each(cases)('$role / $action -> $expected', ({ role, action, expected }) => {
    expect(can(role, action)).toBe(expected);
  });

  it('gives admin every action', () => {
    expect(ACTIONS.every((a) => can('admin', a))).toBe(true);
  });

  it('gives member exactly the allowed set', () => {
    expect(ACTIONS.filter((a) => can('member', a))).toEqual(
      ACTIONS.filter((a) => MEMBER_ALLOWED.includes(a)),
    );
  });

  it.each(['admin', 'member'] as const)('denies an unknown action for %s (fail closed)', (role) => {
    expect(can(role, 'bogus.action' as unknown as Action)).toBe(false);
  });

  it('denies an unknown role (fail closed)', () => {
    expect(can('viewer' as unknown as Role, 'video.read_published')).toBe(false);
  });
});

describe('assertCan', () => {
  it('returns normally when allowed', () => {
    expect(() => assertCan('member', 'share.create')).not.toThrow();
  });

  it('throws AppError forbidden (403) when denied', () => {
    try {
      assertCan('member', 'user.manage');
      expect.unreachable('should have thrown');
    } catch (err) {
      expect(err).toBeInstanceOf(AppError);
      expect((err as AppError).code).toBe('forbidden');
      expect((err as AppError).status).toBe(403);
      expect((err as AppError).message).not.toMatch(/user\.manage|video\.write/);
    }
  });
});
