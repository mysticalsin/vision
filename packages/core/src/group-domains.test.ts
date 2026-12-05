import { describe, expect, it } from 'vitest';
import { isGroupSignInDomain, MANTU_GROUP_SIGN_IN_DOMAINS } from './group-domains.js';

describe('Mantu Group sign-in domains', () => {
  it('lists Amaris and Mantu, and matches those domains exactly', () => {
    expect([...MANTU_GROUP_SIGN_IN_DOMAINS]).toEqual(['amaris.com', 'mantu.com']);
    expect(isGroupSignInDomain('amaris.com')).toBe(true);
    expect(isGroupSignInDomain(' Mantu.COM ')).toBe(true);
    expect(isGroupSignInDomain('sub.mantu.com')).toBe(false);
    expect(isGroupSignInDomain('mantu.com.evil.test')).toBe(false);
    expect(isGroupSignInDomain('gmail.com')).toBe(false);
  });
});
