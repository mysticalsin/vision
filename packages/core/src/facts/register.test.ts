import { describe, expect, it } from 'vitest';
import { canActForSection } from '../access/roles.js';
import { isOverdue, parseFactDraft, parseFactPatch, registerFillBlock } from './register.js';

const draft = {
  company: 'mantu',
  kind: 'fact',
  subject: 'legal_name',
  value: 'TEST Mantu Group',
  source: 'The legal name is TEST Mantu Group.',
  ownerSection: 'bid.qualify',
  reviewDueAt: 1_800_000_000_000,
};

describe('company fact rules', () => {
  it('accepts a Mantu fact whose source contains the value', () => {
    expect(parseFactDraft(draft)).toMatchObject({
      company: 'mantu',
      kind: 'fact',
      value: 'TEST Mantu Group',
      ownerSection: 'bid.qualify',
    });
  });

  it('accepts an Amaris rate card and a skill', () => {
    expect(
      parseFactDraft({
        ...draft,
        company: 'amaris',
        kind: 'rate_card',
        subject: 'TEST consultant day',
        value: 'EUR 0',
        source: 'The TEST consultant day rate is EUR 0.',
        ownerSection: 'bid.pricing',
      }).kind,
    ).toBe('rate_card');
    expect(
      parseFactDraft({
        ...draft,
        kind: 'skill',
        subject: 'TEST Person',
        value: 'delivery lead',
        source: 'TEST Person is a delivery lead.',
        ownerSection: 'bid.solution',
      }).kind,
    ).toBe('skill');
  });

  it('rejects a value that is only part of a longer number in the source', () => {
    expect(() => parseFactDraft({ ...draft, value: '10', source: 'The fee is 100.' })).toThrow(
      /not in the source/,
    );
    expect(parseFactDraft({ ...draft, value: '10', source: 'The fee is 10.' }).value).toBe('10');
  });

  it('rejects a value that is not in the source, an empty value, and a third company', () => {
    expect(() => parseFactDraft({ ...draft, value: 'TEST Other' })).toThrow(/not in the source/);
    expect(() => parseFactDraft({ ...draft, value: '   ' })).toThrow(/value is required/);
    expect(() => parseFactDraft({ ...draft, company: 'other' })).toThrow(/company/);
  });

  it('rejects a review date of 9e15', () => {
    expect(() => parseFactDraft({ ...draft, reviewDueAt: 9e15 })).toThrow(
      'A review date must be after 1970-01-01T00:00:00.000Z and no later than 9999-12-31',
    );
    expect(() => parseFactPatch({ reviewDueAt: 9e15 })).toThrow(
      'A review date must be after 1970-01-01T00:00:00.000Z and no later than 9999-12-31',
    );
  });

  it('rejects reviewDueAt 0 and accepts 1', () => {
    expect(parseFactDraft({ ...draft, reviewDueAt: 1 }).reviewDueAt).toBe(1);
    expect(parseFactPatch({ reviewDueAt: 1 }).reviewDueAt).toBe(1);
    expect(() => parseFactDraft({ ...draft, reviewDueAt: 0 })).toThrow(
      'A review date must be after 1970-01-01T00:00:00.000Z and no later than 9999-12-31',
    );
    expect(() => parseFactPatch({ reviewDueAt: 0 })).toThrow(
      'A review date must be after 1970-01-01T00:00:00.000Z and no later than 9999-12-31',
    );
  });

  it('says an over-long value is too long and an empty value is required', () => {
    expect(() => parseFactDraft({ ...draft, value: '   ' })).toThrow(/A value is required/);
    expect(() => parseFactDraft({ ...draft, value: 'x'.repeat(501) })).toThrow(
      /A value must be at most 500 characters/,
    );
    expect(() => parseFactPatch({ value: '' })).toThrow(/A value is required/);
    expect(() => parseFactPatch({ value: 'x'.repeat(501) })).toThrow(
      /A value must be at most 500 characters/,
    );
    expect(() => parseFactDraft({ ...draft, subject: 's'.repeat(201) })).toThrow(
      /A subject must be at most 200 characters/,
    );
  });

  it('marks a fact overdue only before the review instant', () => {
    expect(isOverdue(100, 101)).toBe(true);
    expect(isOverdue(100, 100)).toBe(false);
    expect(isOverdue(100, 99)).toBe(false);
  });

  it('blocks prefill until the fact is verified and the review is not overdue', () => {
    const now = 1_000;
    expect(registerFillBlock(null, now)).toBe('missing');
    expect(registerFillBlock({ verifiedAt: null, reviewDueAt: 2_000 }, now)).toBe('unverified');
    expect(registerFillBlock({ verifiedAt: 1, reviewDueAt: 500 }, now)).toBe('overdue');
    expect(registerFillBlock({ verifiedAt: 1, reviewDueAt: 1_000 }, now)).toBeNull();
  });

  it('lets platform admin or the owner section act, and nobody else', () => {
    expect(canActForSection(['bid', 'bid.pricing'], 'bid.pricing')).toBe(true);
    expect(canActForSection(['bid', 'bid.solution'], 'bid.pricing')).toBe(false);
    expect(canActForSection(['bid', 'platform.admin'], 'bid.pricing')).toBe(true);
    expect(canActForSection(['bid'], 'bid.pricing')).toBe(false);
  });
});
