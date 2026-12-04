import { describe, expect, it } from 'vitest';
import { isNoReferrerPath, isSignInLinkPage } from '../src/paths.js';

const TOKEN = 'A'.repeat(43);

/** Every URL whose path carries a secret, or whose subresources must not repeat one. */
const SENSITIVE = [
  { name: 'share page', path: `/s/${TOKEN}`, confirm: false },
  { name: 'access share', path: `/auth/s/${TOKEN}`, confirm: false },
  { name: 'public api', path: `/api/public/s/${TOKEN}`, confirm: false },
  { name: 'asset', path: '/assets/app.js', confirm: false },
  { name: 'confirm page', path: `/sign-in/link/${TOKEN}`, confirm: true },
  { name: 'auth link', path: `/api/auth/link/${TOKEN}`, confirm: false },
] as const;

/**
 * Spellings that hide a sensitive route until the path is canonical.
 * `%252F` and `%25252F` are the slash encoded two and three times.
 * `/./` and `/x/../` are inserted in front so a prefix match cannot see the route.
 */
function variants(path: string): { kind: string; value: string }[] {
  const rest = path.slice(1);
  const slash = rest.indexOf('/');
  const head = slash === -1 ? rest : rest.slice(0, slash);
  const tail = slash === -1 ? '' : rest.slice(slash + 1);
  const atSlash = (encoded: string) => (slash === -1 ? `/${head}` : `/${head}${encoded}${tail}`);
  return [
    { kind: '%252F', value: atSlash('%252F') },
    { kind: '%25252F', value: atSlash('%25252F') },
    { kind: 'mixed case', value: path.replace(/[a-z]/g, (letter) => letter.toUpperCase()) },
    { kind: '%2f', value: atSlash('%2f') },
    { kind: '//', value: `//${rest}` },
    { kind: '/./', value: `/./${rest}` },
    { kind: '/x/../', value: `/x/../${rest}` },
    { kind: 'trailing slash', value: `${path}/` },
  ];
}

const CASES = SENSITIVE.flatMap((route) =>
  variants(route.path).map((variant) => ({ ...route, ...variant })),
);

describe('sensitive paths, canonical form', () => {
  it.each(CASES)('$name stays sensitive as $kind ($value)', ({ value, confirm }) => {
    expect(isNoReferrerPath(value), value).toBe(true);
    expect(isSignInLinkPage(value), value).toBe(confirm);
  });

  it('keeps a secret that dot segments would walk out of', () => {
    expect(isNoReferrerPath('/api/public/s/../../admin')).toBe(true);
    expect(isNoReferrerPath(`/sign-in/link/${TOKEN}/../../library`)).toBe(true);
    expect(isSignInLinkPage(`/sign-in/link/${TOKEN}/../../library`)).toBe(true);
  });

  it.each([
    '/sign-in',
    '/sign-in/linker',
    '/Sign-in/linker',
    '/sign-in/%6Cinker',
    '/sign-in/%252Flinker',
    '/sign-in/linknot',
    `/x/../sign-in/linker`,
    '/api/publicity',
    '/api/auth/linker',
    '/auth/staff',
    '/sample/abc',
    '/assetsx',
    `/ss/${TOKEN}`,
    '/library',
  ])('does not treat %s as sensitive', (path) => {
    expect(isNoReferrerPath(path), path).toBe(false);
    expect(isSignInLinkPage(path), path).toBe(false);
  });

  it('fails closed when decoding cannot finish', () => {
    const over = `/sign-in${'%2525252F'}link/${TOKEN}`;
    for (const path of ['/sign-in/%', '/sign-in/%ZZ', '/library/%ZZ', over]) {
      expect(isNoReferrerPath(path), path).toBe(true);
      expect(isSignInLinkPage(path), path).toBe(false);
    }
  });
});
