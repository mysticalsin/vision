import { describe, expect, it } from 'vitest';
import {
  AppError,
  createShareBodySchema,
  buyerFacingShareTitle,
  defaultShareTitle,
  newShareToken,
  decryptShareToken,
  encryptShareToken,
  normalizeShareBodyInput,
  resolveExpiry,
  sha256Hex,
  shareState,
} from './index.js';

const NOW = 1_800_000_000_000;
const DAY = 86_400_000;
const ID = '01ARYZ6S41TSV4RRFFQ69G5FAV';
const ID2 = '01ARYZ6S41TSV4RRFFQ69G5FAW';

describe('shareState', () => {
  it('is active before expiry, expired exactly at expiry, revoked beats expired', () => {
    expect(shareState({ expiresAt: NOW + 1, revokedAt: null }, NOW)).toBe('active');
    expect(shareState({ expiresAt: NOW, revokedAt: null }, NOW)).toBe('expired');
    expect(shareState({ expiresAt: NOW - 1, revokedAt: null }, NOW)).toBe('expired');
    expect(shareState({ expiresAt: null, revokedAt: null }, NOW)).toBe('active');
    expect(shareState({ expiresAt: NOW - DAY, revokedAt: NOW - 2 * DAY }, NOW)).toBe('revoked');
    expect(shareState({ expiresAt: null, revokedAt: NOW }, NOW)).toBe('revoked');
  });
});

describe('resolveExpiry', () => {
  it('maps days exactly and never to null', () => {
    expect(resolveExpiry({ kind: 'days', days: 30 }, NOW)).toBe(NOW + 30 * DAY);
    expect(resolveExpiry({ kind: 'days', days: 7 }, NOW)).toBe(NOW + 7 * DAY);
    expect(resolveExpiry({ kind: 'never' }, NOW)).toBeNull();
  });

  it('accepts a future date up to five years and rejects beyond or past', () => {
    expect(resolveExpiry({ kind: 'date', at: NOW + DAY }, NOW)).toBe(NOW + DAY);
    const cap = new Date(NOW);
    cap.setUTCFullYear(cap.getUTCFullYear() + 5);
    expect(resolveExpiry({ kind: 'date', at: cap.getTime() }, NOW)).toBe(cap.getTime());
    for (const at of [cap.getTime() + 1, NOW, NOW - 1]) {
      expect(() => resolveExpiry({ kind: 'date', at }, NOW)).toThrow(AppError);
    }
  });
});

describe('defaultShareTitle', () => {
  it('uses the first title, plus a count of the rest, within 200 characters', () => {
    expect(defaultShareTitle(['Invoice matching'])).toBe('Invoice matching');
    expect(defaultShareTitle(['A', 'B', 'C'])).toBe('A + 2 more');
    expect(defaultShareTitle([''])).toBe('Screening');
    expect(defaultShareTitle(['   ', 'Harbour'])).toBe('Harbour');
    expect(defaultShareTitle(['', 'Harbour', 'Second'])).toBe('Harbour + 1 more');
    const long = defaultShareTitle(['x'.repeat(300), 'B']);
    expect(long.length).toBeLessThanOrEqual(200);
    expect(long.endsWith(' + 1 more')).toBe(true);
    expect(defaultShareTitle(['y'.repeat(300)])).toHaveLength(200);
  });

  it('does not cut an emoji in half when a long title is shortened', () => {
    const film = '\uD83C\uDFAC';
    const title = defaultShareTitle([film.repeat(100), 'Second']);
    const suffix = ' + 1 more';
    expect(title.endsWith(suffix)).toBe(true);
    expect(title.length).toBeLessThanOrEqual(200);
    const head = title.slice(0, -suffix.length);
    const last = head.charCodeAt(head.length - 1);
    expect(last < 0xd800 || last > 0xdbff).toBe(true);
  });
});

describe('buyerFacingShareTitle', () => {
  const cedar = { title: 'Cedar payroll briefing', audience: 'internal' as const };
  const harbor = { title: 'Harbor office walkthrough', audience: 'external' as const };

  it('rebuilds a generated title from the videos a buyer can still see', () => {
    const items = [cedar, harbor];
    const stored = defaultShareTitle(items.map((item) => item.title));
    expect(stored).toBe('Cedar payroll briefing + 1 more');
    expect(buyerFacingShareTitle(stored, items)).toBe('Harbor office walkthrough');
  });

  it('drops the hidden count when a later video becomes internal', () => {
    const items = [harbor, cedar, { title: 'Maple intro', audience: 'named_client' as const }];
    const stored = defaultShareTitle(items.map((item) => item.title));
    expect(stored).toBe('Harbor office walkthrough + 2 more');
    expect(buyerFacingShareTitle(stored, items)).toBe('Harbor office walkthrough + 1 more');
  });

  it('keeps a title the sender typed, and a missing title', () => {
    expect(buyerFacingShareTitle('Q3 stories', [cedar, harbor])).toBe('Q3 stories');
    expect(buyerFacingShareTitle(null, [cedar, harbor])).toBeNull();
  });

  it('leaves a generated title unchanged when every video stays visible', () => {
    const items = [harbor, { title: 'Cedar payroll briefing', audience: null }];
    const stored = defaultShareTitle(items.map((item) => item.title));
    expect(buyerFacingShareTitle(stored, items)).toBe(stored);
  });

  it('does not name a video when the generated title has nothing left to show', () => {
    expect(buyerFacingShareTitle(defaultShareTitle([cedar.title]), [cedar])).toBe('Screening');
  });
});

describe('normalizeShareBodyInput', () => {
  it('dedupes video ids and normalised recipients, keeping first-occurrence order', () => {
    const out = normalizeShareBodyInput({
      videoIds: [ID2, ID, ID2],
      recipients: ['Jane@Client.com', ' jane@client.com', 'bob@client.com'],
    }) as { videoIds: string[]; recipients: string[] };
    expect(out.videoIds).toEqual([ID2, ID]);
    expect(out.recipients).toEqual(['jane@client.com', 'bob@client.com']);
  });

  it('applies the limits after deduping', () => {
    const schema = createShareBodySchema(NOW);
    const body = normalizeShareBodyInput({
      videoIds: Array.from({ length: 30 }, () => ID),
      recipients: Array.from({ length: 60 }, () => 'a@client.com'),
      expiry: { kind: 'never' },
    });
    expect(schema.safeParse(body).success).toBe(true);
  });

  it('leaves anything it does not understand for the schema to reject', () => {
    expect(normalizeShareBodyInput(null)).toBeNull();
    expect(normalizeShareBodyInput({ videoIds: 'x', recipients: [1] })).toEqual({
      videoIds: 'x',
      recipients: [1],
    });
  });
});

describe('newShareToken', () => {
  it('is 128-bit base64url and the hash is its SHA-256 hex', async () => {
    const { token, tokenHash } = await newShareToken();
    expect(token).toMatch(/^[A-Za-z0-9_-]{22}$/);
    expect(tokenHash).toBe(await sha256Hex(token));
    expect((await newShareToken()).token).not.toBe(token);
  });
});

describe('stored share link', () => {
  const KEY = 'k'.repeat(40);
  it('round-trips the token, with a fresh IV each time, and never contains it in clear', async () => {
    const token = 'AbCdEfGhIjKlMnOpQrStUv';
    const a = await encryptShareToken(KEY, token);
    const b = await encryptShareToken(KEY, token);
    expect(a).not.toBe(b);
    expect(a).toMatch(/^[\w-]{16}\.[\w-]+$/);
    expect(a).not.toContain(token);
    expect(await decryptShareToken(KEY, a)).toBe(token);
  });

  it('refuses another key, tampering and garbage', async () => {
    const sealed = await encryptShareToken(KEY, 'token-value');
    expect(await decryptShareToken('z'.repeat(40), sealed)).toBeNull();
    const [iv, cipher] = sealed.split('.') as [string, string];
    expect(await decryptShareToken(KEY, `${iv}.${cipher.slice(0, -2)}AA`)).toBeNull();
    for (const bad of ['', 'x', 'a.b.c', `${iv}.`, '.abc']) {
      expect(await decryptShareToken(KEY, bad)).toBeNull();
    }
  });
});
