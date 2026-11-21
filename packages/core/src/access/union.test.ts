import { describe, expect, it } from 'vitest';
import { SECTIONS, unionSections } from './roles.js';

describe('union of roles', () => {
  it('keeps a section when any role grants it, in the fixed order', () => {
    expect(
      unionSections([
        ['bid.reviews', 'bid'],
        ['bid.pricing.approve', 'bid.pricing', 'bid'],
        ['not-a-section'],
      ]),
    ).toEqual(['bid', 'bid.pricing', 'bid.pricing.approve', 'bid.reviews']);
  });

  it('drops unknown sections and returns nothing for an empty holder', () => {
    expect(unionSections([['nope'], []])).toEqual([]);
    expect(unionSections([])).toEqual([]);
  });

  it('drops win and loss when a role is normalised, because that page does not exist', () => {
    expect(unionSections([['videos', 'winloss'], ['winloss']])).toEqual(['videos']);
  });

  it('does not invent a section that no role granted', () => {
    const held = unionSections([['videos'], ['shares']]);
    expect(held).toEqual(['videos', 'shares']);
    expect(held).not.toContain('platform.admin');
    expect(
      SECTIONS.every(
        (section) => section === 'videos' || section === 'shares' || !held.includes(section),
      ),
    ).toBe(true);
  });
});
