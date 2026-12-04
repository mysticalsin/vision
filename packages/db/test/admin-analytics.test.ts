import { env } from 'cloudflare:test';
import { beforeEach, describe, expect, it } from 'vitest';
import { adminAnalytics, createDb, shares, users, type Db } from '../src/index.js';

const db: Db = createDb(env.DB);

beforeEach(async () => {
  await env.DB.batch(
    ['shares', 'user_roles', 'users'].map((t) => env.DB.prepare(`DELETE FROM ${t}`)),
  );
});

let clock = 1_700_000_000_000;
const tick = () => (clock += 1000);

const unnamedMember = (userId: string) => `Unnamed member ${userId.slice(-8)}`;

describe('globalAnalytics sharer names', () => {
  it('keeps a display name and never falls back to the staff email', async () => {
    const named = await users.create(db, {
      email: 'ada.admin@example.com',
      name: 'Ada Admin',
      role: 'admin',
      createdAt: tick(),
    });
    const unnamed = await users.create(db, {
      email: 'unnamed.staff@example.com',
      role: 'member',
      createdAt: tick(),
    });
    const blank = await users.create(db, {
      email: 'blank.staff@example.com',
      name: '   ',
      role: 'member',
      createdAt: tick(),
    });
    const screening = async (by: string) => {
      await shares.create(db, {
        tokenHash: `hash-${by}-${tick()}`,
        createdBy: by,
        title: 'Synthetic screening',
        expiresAt: null,
        createdAt: tick(),
      });
    };
    await screening(named.id);
    await screening(named.id);
    await screening(unnamed.id);
    await screening(blank.id);

    const now = tick();
    const result = await adminAnalytics.globalAnalytics(db, { since: 0, now });

    expect(result.totals).toEqual({
      publishedVideos: 0,
      screeningsCreated: 4,
      activeScreenings: 4,
      viewers: 0,
      opens: 0,
      plays: 0,
      watchedMs: 0,
      forwards: 0,
    });
    expect(result.topByPlays).toEqual([]);
    expect(result.topByShares).toEqual([]);
    expect(result.recentForwards).toEqual([]);
    expect(result.topSharers).toEqual([
      { userId: named.id, name: 'Ada Admin', screenings: 2 },
      { userId: unnamed.id, name: unnamedMember(unnamed.id), screenings: 1 },
      { userId: blank.id, name: unnamedMember(blank.id), screenings: 1 },
    ]);
    expect(unnamedMember(unnamed.id)).not.toBe(unnamedMember(blank.id));
    const text = JSON.stringify(result);
    expect(text).not.toContain('ada.admin@example.com');
    expect(text).not.toContain('unnamed.staff@example.com');
    expect(text).not.toContain('blank.staff@example.com');
    expect(text).not.toContain('@');
  });
});
