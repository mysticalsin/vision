import { describe, expect, it } from 'vitest';
import {
  displayNameFromEmail,
  emailDomain,
  newId,
  normalizeEmail,
  processingInstanceId,
  stableId,
} from './ids.js';

const ULID = /^[0-9A-HJKMNP-TV-Z]{26}$/;

describe('newId', () => {
  it('returns a 26-char Crockford base32 ULID', () => {
    expect(newId()).toMatch(ULID);
  });

  it('encodes the timestamp in the first 10 chars (spec example)', () => {
    expect(newId(1469918176385).slice(0, 10)).toBe('01ARYZ6S41');
  });

  it('sorts lexicographically by time', () => {
    expect(newId(1_000_000) < newId(1_000_001)).toBe(true);
    expect(newId(0).slice(0, 10)).toBe('0000000000');
  });

  it('is unique across many calls in the same millisecond', () => {
    const ids = new Set(Array.from({ length: 5000 }, () => newId(42)));
    expect(ids.size).toBe(5000);
  });

  it('uses the current time by default', () => {
    const before = newId(Date.now() - 1000).slice(0, 10);
    const id = newId().slice(0, 10);
    expect(id >= before).toBe(true);
  });
});

describe('processingInstanceId', () => {
  it('is the version id, a hyphen, and a fresh ULID, within the workflow instance limit', () => {
    const versionId = '01ARYZ6S41TSV4RRFFQ69G5FAV';
    const id = processingInstanceId(versionId, 1469918176385);
    expect(id.startsWith(`${versionId}-`)).toBe(true);
    expect(id.slice(versionId.length + 1)).toMatch(ULID);
    expect(id.length).toBeLessThanOrEqual(100);
    expect(processingInstanceId(versionId, 42)).not.toBe(processingInstanceId(versionId, 42));
  });
});

describe('normalizeEmail', () => {
  it('trims and lowercases', () => {
    expect(normalizeEmail('  Jane@Client.COM ')).toBe('jane@client.com');
  });
});

describe('emailDomain', () => {
  it('returns the lowercased domain', () => {
    expect(emailDomain('Jane@Client.COM')).toBe('client.com');
  });

  it('uses the part after the last @', () => {
    expect(emailDomain('"a@b"@Mantu.com')).toBe('mantu.com');
  });

  it('returns an empty string when there is no @', () => {
    expect(emailDomain('nope')).toBe('');
  });
});

describe('displayNameFromEmail', () => {
  it.each([
    ['owner.person@vision.invalid', 'Owner Person'],
    ['OWNER_PERSON@vision.invalid', 'Owner Person'],
    ['jean-luc.picard@amaris.com', 'Jean Luc Picard'],
    ['sam.staff+demo@example.invalid', 'Sam Staff'],
    ['admin@mantu.com', 'Admin'],
    ['a.b.c@mantu.com', 'A B C'],
    ['+@mantu.com', '+'],
    ['...@mantu.com', '...'],
  ])('%s -> %s', (email, name) => {
    expect(displayNameFromEmail(email)).toBe(name);
  });
});

describe('stableId', () => {
  it('is a ULID-shaped id that depends only on the key', async () => {
    const a = await stableId('share_flagged:u1:s1:v1');
    expect(a).toMatch(ULID);
    expect(await stableId('share_flagged:u1:s1:v1')).toBe(a);
    expect(await stableId('share_flagged:u1:s1:v2')).not.toBe(a);
  });
});
