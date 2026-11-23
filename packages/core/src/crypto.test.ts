import { createHash, createHmac } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  BASE64URL_256BIT,
  base64url,
  constantTimeEqual,
  fromBase64url,
  hmacSha256Hex,
  randomToken,
  sha256Hex,
  sha256HexBytes,
  toHex,
} from './crypto.js';

describe('base64url', () => {
  it('matches Node for every input length (no padding, URL-safe alphabet)', () => {
    for (let len = 0; len <= 40; len++) {
      const bytes = Uint8Array.from({ length: len }, (_, i) => (i * 37 + 250) & 0xff);
      expect(base64url(bytes)).toBe(Buffer.from(bytes).toString('base64url'));
    }
  });

  it('uses - and _ rather than + and /', () => {
    expect(base64url(Uint8Array.of(0xfb, 0xff, 0xfe))).toBe('-__-');
  });
});

describe('toHex', () => {
  it('zero-pads each byte', () => {
    expect(toHex(Uint8Array.of(0, 1, 15, 16, 255))).toBe('00010f10ff');
  });
});

describe('randomToken', () => {
  it('is 256 bits by default: 43 base64url chars', () => {
    expect(randomToken()).toMatch(BASE64URL_256BIT);
  });

  it('never repeats', () => {
    expect(new Set(Array.from({ length: 2000 }, () => randomToken())).size).toBe(2000);
  });

  it('honours the requested size', () => {
    expect(Buffer.from(randomToken(16), 'base64url')).toHaveLength(16);
  });
});

describe('sha256Hex', () => {
  it('matches Node', async () => {
    expect(await sha256Hex('héllo')).toBe(createHash('sha256').update('héllo').digest('hex'));
  });
});

describe('sha256HexBytes', () => {
  it('hashes a whole buffer and does not include bytes outside a view', async () => {
    const whole = Uint8Array.of(1, 2, 3, 4);
    expect(await sha256HexBytes(whole)).toBe(createHash('sha256').update(whole).digest('hex'));
    const packed = Uint8Array.of(9, 1, 2, 3, 4, 8);
    const view = packed.subarray(1, 5);
    expect(await sha256HexBytes(view)).toBe(createHash('sha256').update(whole).digest('hex'));
    expect(await sha256HexBytes(view)).not.toBe(createHash('sha256').update(packed).digest('hex'));
  });
});

describe('hmacSha256Hex', () => {
  it('matches Node and depends on the secret', async () => {
    const expected = createHmac('sha256', 'secret').update('message').digest('hex');
    expect(await hmacSha256Hex('secret', 'message')).toBe(expected);
    expect(await hmacSha256Hex('other', 'message')).not.toBe(expected);
  });
});

describe('constantTimeEqual', () => {
  it('compares equal-length and different-length strings', () => {
    expect(constantTimeEqual('abc', 'abc')).toBe(true);
    expect(constantTimeEqual('abc', 'abd')).toBe(false);
    expect(constantTimeEqual('abc', 'abcd')).toBe(false);
  });
});

describe('fromBase64url', () => {
  it('round-trips every input length and matches Node', () => {
    for (let len = 0; len <= 40; len++) {
      const bytes = Uint8Array.from({ length: len }, (_, i) => (i * 59 + 7) & 0xff);
      expect(fromBase64url(base64url(bytes))).toEqual(bytes);
    }
  });

  it('rejects text that is not canonical unpadded base64url', () => {
    for (const bad of ['a', 'ab=c', 'a+b/', 'ab=', 'a b', 'AB', 'AAAAA']) {
      expect(fromBase64url(bad), bad).toBeNull();
    }
  });
});
