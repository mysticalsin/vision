import { describe, expect, it } from 'vitest';
import {
  buyerShareStillOpen,
  buyerShareVisible,
  rightsVerdict,
  type RightsFacts,
} from './rooms.js';

const NOW = 1_700_000_000_000;

const facts = (audience: RightsFacts['audience']): RightsFacts => ({
  status: 'cleared',
  audience,
  channels: ['link'],
  expiresAt: null,
  reviewDueAt: null,
});

describe('buyerShareVisible', () => {
  it('hides an internal audience and shows every other one, including none', () => {
    expect(buyerShareVisible('internal')).toBe(false);
    expect(buyerShareVisible('external')).toBe(true);
    expect(buyerShareVisible('named_client')).toBe(true);
    expect(buyerShareVisible(null)).toBe(true);
    expect(buyerShareVisible(undefined)).toBe(true);
  });

  it('is the internal-only block on a new screening link', () => {
    expect(rightsVerdict(facts('internal'), 'off', NOW).block).toBe('internal_only');
    expect(rightsVerdict(facts('internal'), 'enforce', NOW).block).toBe('internal_only');
    expect(rightsVerdict(facts('external'), 'off', NOW).block).toBe(null);
    expect(rightsVerdict(facts('named_client'), 'enforce', NOW).block).toBe('named_client_only');
    expect(rightsVerdict({ ...facts(null), status: 'illustrative' }, 'enforce', NOW).block).toBe(
      null,
    );
  });
});

describe('buyerShareStillOpen', () => {
  it('keeps a missing record and an unreviewed external story visible', () => {
    expect(buyerShareStillOpen(null, 'off', NOW)).toBe(true);
    expect(buyerShareStillOpen({ ...facts('external'), status: 'unreviewed' }, 'off', NOW)).toBe(
      true,
    );
  });

  it('hides revoked, expired, stale, internal, and a channel that is not the link', () => {
    expect(buyerShareStillOpen({ ...facts('external'), status: 'revoked' }, 'off', NOW)).toBe(
      false,
    );
    expect(buyerShareStillOpen({ ...facts('external'), expiresAt: NOW }, 'off', NOW)).toBe(false);
    expect(buyerShareStillOpen({ ...facts('external'), expiresAt: NOW + 1 }, 'off', NOW)).toBe(
      true,
    );
    expect(buyerShareStillOpen({ ...facts('external'), expiresAt: NOW + 1 }, 'enforce', NOW)).toBe(
      true,
    );
    expect(buyerShareStillOpen({ ...facts('external'), reviewDueAt: NOW }, 'off', NOW)).toBe(false);
    expect(buyerShareStillOpen(facts('internal'), 'off', NOW)).toBe(false);
    expect(buyerShareStillOpen({ ...facts('external'), channels: ['meeting'] }, 'off', NOW)).toBe(
      false,
    );
  });

  it('shows a story whose channels include the link, and one with no channel list', () => {
    expect(
      buyerShareStillOpen({ ...facts('external'), channels: ['link', 'email'] }, 'off', NOW),
    ).toBe(true);
    expect(buyerShareStillOpen({ ...facts('external'), channels: [] }, 'off', NOW)).toBe(true);
  });

  it('hides a missing row, an unreviewed story, and a null audience when the gate is enforce', () => {
    expect(buyerShareStillOpen(null, 'enforce', NOW)).toBe(false);
    expect(
      buyerShareStillOpen({ ...facts('external'), status: 'unreviewed' }, 'enforce', NOW),
    ).toBe(false);
    expect(buyerShareStillOpen({ ...facts(null), status: 'unreviewed' }, 'enforce', NOW)).toBe(
      false,
    );
  });

  it('keeps a missing row, an unreviewed story, and a null audience when the gate is off', () => {
    expect(buyerShareStillOpen(null, 'off', NOW)).toBe(true);
    expect(buyerShareStillOpen({ ...facts('external'), status: 'unreviewed' }, 'off', NOW)).toBe(
      true,
    );
    expect(buyerShareStillOpen({ ...facts(null), status: 'unreviewed' }, 'off', NOW)).toBe(true);
  });

  it('keeps a cleared story with a null audience under either gate', () => {
    expect(buyerShareStillOpen({ ...facts(null), status: 'cleared' }, 'off', NOW)).toBe(true);
    expect(buyerShareStillOpen({ ...facts(null), status: 'cleared' }, 'enforce', NOW)).toBe(true);
  });
});
