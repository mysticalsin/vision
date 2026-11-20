import { describe, expect, it } from 'vitest';
import { buyerShareVisible, rightsVerdict, type RightsFacts } from './rooms.js';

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
    expect(rightsVerdict(facts('named_client'), 'enforce', NOW).block).toBe(null);
    expect(rightsVerdict({ ...facts(null), status: 'illustrative' }, 'enforce', NOW).block).toBe(
      null,
    );
  });
});
