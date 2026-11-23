import { describe, expect, it } from 'vitest';
import { fetchMe, safeNext } from '@/lib/auth';
import { MEMBER, json, stubApi } from './helpers';

describe('safeNext()', () => {
  it.each([
    ['/customers', '/customers'],
    ['/videos/01ABC?t=30#x', '/videos/01ABC?t=30#x'],
    ['/', '/'],
  ])('keeps the same-origin path %s', (input, expected) => {
    expect(safeNext(input)).toBe(expected);
  });

  it.each([
    null,
    undefined,
    '',
    'customers',
    '//evil.example/x',
    '///evil.example',
    'https://evil.example/x',
    'http://localhost:8788/x',
    'javascript:alert(1)',
    '/\\evil.example',
    '/sign-in',
    '/sign-in?next=/x',
    '/.//evil.com',
    '/a/..//evil.com',
    '/./\t/evil.com',
    '/\t/evil.com',
    '/\n/evil.com',
    '/\r\n/evil.com',
    '/./\\evil.com',
    '/.\\/evil.com',
    '/../..//evil.com',
    '\t//evil.com',
    ' //evil.com',
    '\u0000//evil.com',
    'java\tscript:alert(1)',
    '/%2e/%2e//evil.com'.replace(/%2e/g, '.'),
  ])('falls back to the library for %s', (input) => {
    expect(safeNext(input)).toBe('/');
  });
});

describe('safeNext() keeps harmless paths and encoded text', () => {
  it.each(['/%2F/evil.com', '/%5Cevil.com', '/a/../customers'])(
    '%s stays a single-slash path',
    (input) => {
      expect(safeNext(input)).toMatch(/^\/(?!\/)/);
    },
  );
  it('normalises dot segments to the real path', () => {
    expect(safeNext('/a/../customers')).toBe('/customers');
  });
  it('strips control characters before judging', () => {
    expect(safeNext('/cust\tomers')).toBe('/customers');
  });
});

describe('fetchMe()', () => {
  it('returns the user', async () => {
    stubApi({ '/api/me': () => json({ user: MEMBER }) });
    await expect(fetchMe()).resolves.toEqual({
      ...MEMBER,
      sections: ['videos', 'shares'],
    });
  });

  it('returns null on 401 and throws on other failures', async () => {
    stubApi({ '/api/me': () => json({ error: { code: 'unauthenticated' } }, 401) });
    await expect(fetchMe()).resolves.toBeNull();
    stubApi({ '/api/me': () => json({ error: { code: 'internal' } }, 500) });
    await expect(fetchMe()).rejects.toMatchObject({ status: 500 });
  });
});
