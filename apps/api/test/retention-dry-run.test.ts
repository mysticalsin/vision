import { env } from 'cloudflare:test';
import { beforeEach, describe, expect, it } from 'vitest';
import { BUYER_RETENTION_MS } from '@vision/core';
import { createDb, createRetentionStore } from '@vision/db';
import { signedIn, testDeps } from './helpers.js';

/** Store-level dry-run. Each test hits one guard. A row that matches is counted and left in place. */
const NOW = 1_800_000_000_000;
const DAY = 24 * 60 * 60 * 1000;
const db = createDb(env.DB);
const deps = testDeps({ clock: { now: () => NOW } });

const run = (sql: string, ...binds: unknown[]) =>
  env.DB.prepare(sql)
    .bind(...binds)
    .run();
const all = async <T = Record<string, unknown>>(sql: string, ...binds: unknown[]) =>
  (
    await env.DB.prepare(sql)
      .bind(...binds)
      .all<T>()
  ).results;

const TABLES = [
  'assumption_entries',
  'calculator_opens',
  'champion_briefs',
  'buyer_content_clock',
  'share_questions',
  'share_recipients',
  'viewer_sessions',
  'viewers',
  'shares',
  'uploads',
  'sessions',
  'users',
];

beforeEach(async () => {
  await env.DB.batch(TABLES.map((table) => env.DB.prepare(`DELETE FROM ${table}`)));
});

describe('retention store dry-run', () => {
  it('counts viewers it would anonymise and does not change them', async () => {
    const user = await signedIn(deps, 'admin');
    await run(
      `INSERT INTO shares (id, token_hash, created_by, created_at, expires_at) VALUES ('S1', 'h1', ?, 1, ?)`,
      user.user.id,
      NOW - DAY,
    );
    await run(
      `INSERT INTO viewers (id, share_id, email, domain, origin, first_verified_at, last_seen_at) VALUES ('VW1', 'S1', 'viewer@example.test', 'example.test', 'invited', 1, 1)`,
    );
    const store = createRetentionStore(db, { dryRun: true });
    expect(await store.anonymiseEndedViewers(NOW, 100)).toBe(1);
    expect(await all('SELECT id, email, domain FROM viewers')).toEqual([
      { id: 'VW1', email: 'viewer@example.test', domain: 'example.test' },
    ]);
  });

  it('counts abandoned uploads it would delete and leaves the rows', async () => {
    await run(
      `INSERT INTO uploads (id, kind, key, r2_upload_id, filename, created_by, created_at, completed_at) VALUES ('U1', 'final', 'key-U1', 'r2-U1', 'clip.mp4', NULL, ?, NULL)`,
      NOW - 8 * DAY,
    );
    const store = createRetentionStore(db, { dryRun: true });
    const listed = await store.listAbandonedUploads(NOW - 7 * DAY, NOW, 25);
    expect(listed.map((row) => row.id)).toEqual(['U1']);
    expect(
      await store.deleteAbandonedUploads(
        listed.map((row) => row.id),
        NOW,
      ),
    ).toEqual(['U1']);
    expect(await all('SELECT id, completed_at FROM uploads')).toEqual([
      { id: 'U1', completed_at: null },
    ]);
  });

  it('counts a due buyer concern and deletes neither the content nor the clock', async () => {
    const user = await signedIn(deps, 'admin');
    const old = NOW - BUYER_RETENTION_MS - 1;
    await run(
      `INSERT INTO shares (id, token_hash, created_by, created_at) VALUES ('S1', 'h1', ?, 1)`,
      user.user.id,
    );
    await run(
      `INSERT INTO viewers (id, share_id, email, domain, origin, first_verified_at, last_seen_at) VALUES ('VW1', 'S1', 'buyer@example.test', 'example.test', 'invited', 1, 1)`,
    );
    await run(
      `INSERT INTO share_questions (id, share_id, viewer_id, body, status, created_at) VALUES ('Q1', 'S1', 'VW1', 'synthetic', 'open', ?)`,
      old,
    );
    await run(
      `INSERT INTO buyer_content_clock (kind, key, first_stored_at) VALUES ('question', 'VW1:Q1', ?)`,
      old,
    );
    const store = createRetentionStore(db, { dryRun: true });
    expect(await store.purgeBuyerConcern('questions', NOW - BUYER_RETENTION_MS, 500)).toEqual({
      content: 1,
      clocks: 1,
    });
    expect(await all('SELECT id FROM share_questions')).toEqual([{ id: 'Q1' }]);
    expect(await all('SELECT kind, key FROM buyer_content_clock')).toEqual([
      { kind: 'question', key: 'VW1:Q1' },
    ]);
  });

  it('counts an unsaved clock it would purge and leaves the row', async () => {
    const old = NOW - BUYER_RETENTION_MS - 1;
    await run(
      `INSERT INTO buyer_content_clock (kind, key, first_stored_at) VALUES ('question', 'missing:dry', ?)`,
      old,
    );
    const store = createRetentionStore(db, { dryRun: true });
    expect(await store.purgeUnsavedClocks(NOW - BUYER_RETENTION_MS, 500)).toBe(1);
    expect(await all('SELECT kind, key FROM buyer_content_clock')).toEqual([
      { kind: 'question', key: 'missing:dry' },
    ]);
  });
});
