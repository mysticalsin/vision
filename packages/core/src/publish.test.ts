import { describe, expect, it } from 'vitest';
import {
  canPublish,
  confirmedCustomerIds,
  type PublishDetection,
  type PublishVersion,
} from './publish.js';

const ready: PublishVersion = { status: 'ready' };
const review: PublishVersion = { status: 'needs_review' };
const confirmed = (customer: string): PublishDetection => ({
  status: 'confirmed',
  matchedCustomerId: customer,
});
const dismissed: PublishDetection = { status: 'dismissed', matchedCustomerId: null };
const pending: PublishDetection = { status: 'pending', matchedCustomerId: null };

const customers = { section: 'customers' as const };
const anonymised = { section: 'anonymised' as const, noCustomerConfirmed: true };

describe('canPublish', () => {
  it.each([review, ready])('accepts a %o version with all detections resolved', (version) => {
    expect(canPublish(version, [confirmed('c1'), dismissed], customers)).toEqual({ ok: true });
    expect(canPublish(version, [dismissed], anonymised)).toEqual({ ok: true });
  });

  it.each(['uploading', 'processing', 'failed'])('refuses a %s version', (status) => {
    const result = canPublish({ status }, [confirmed('c1')], customers);
    expect(result.ok).toBe(false);
  });

  it('blocks any pending detection, for either section', () => {
    for (const decision of [customers, anonymised]) {
      const result = canPublish(ready, [confirmed('c1'), pending, pending], decision);
      expect(result).toMatchObject({ ok: false });
      expect((result as { reasons: string[] }).reasons.join(' ')).toContain('2 customer-name');
    }
    expect(canPublish(ready, [pending], anonymised).ok).toBe(false);
  });

  it('Customers needs a confirmed customer', () => {
    expect(canPublish(ready, [], customers).ok).toBe(false);
    expect(canPublish(ready, [dismissed], customers).ok).toBe(false);
    // A "confirmed" row without a customer link does not count.
    expect(
      canPublish(ready, [{ status: 'confirmed', matchedCustomerId: null }], customers).ok,
    ).toBe(false);
  });

  it('Anonymised needs the explicit no-customer confirmation, even with no detections at all', () => {
    expect(canPublish(ready, [], { section: 'anonymised' }).ok).toBe(false);
    expect(canPublish(ready, [], { section: 'anonymised', noCustomerConfirmed: false }).ok).toBe(
      false,
    );
    expect(canPublish(ready, [], anonymised)).toEqual({ ok: true });
  });

  it('Anonymised refuses a confirmed customer even when the admin says there is none', () => {
    const result = canPublish(ready, [confirmed('c1')], anonymised);
    expect(result).toMatchObject({ ok: false });
  });

  it('Anonymised refuses a confirmed detection that is not linked to a customer', () => {
    const result = canPublish(
      ready,
      [{ status: 'confirmed', matchedCustomerId: null }],
      anonymised,
    );
    expect(result.ok).toBe(false);
  });

  it('lists every reason at once', () => {
    const result = canPublish({ status: 'failed' }, [pending, confirmed('c1')], {
      section: 'anonymised',
    });
    expect(result.ok).toBe(false);
    expect((result as { reasons: string[] }).reasons).toHaveLength(4);
  });
});

describe('confirmedCustomerIds', () => {
  it('returns the distinct customers of confirmed detections only', () => {
    expect(
      confirmedCustomerIds([
        confirmed('c1'),
        confirmed('c2'),
        confirmed('c1'),
        dismissed,
        pending,
        { status: 'dismissed', matchedCustomerId: 'c3' },
      ]),
    ).toEqual(['c1', 'c2']);
  });
});
