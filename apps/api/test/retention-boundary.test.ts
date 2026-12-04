import { env } from 'cloudflare:test';
import { beforeEach, describe, expect, it } from 'vitest';
import {
  ABANDONED_UPLOAD_RETENTION_MS,
  BUYER_RETENTION_MS,
  DEV_OUTBOX_RETENTION_MS,
  OTP_RETENTION_MS,
  RATE_LIMIT_RETENTION_MS,
  READ_NOTIFICATION_RETENTION_MS,
  SCOPE_DECISION_RETENTION_MS,
  resolveRetentionMonths,
  retentionCutoff,
  runRetention,
} from '@vision/core';
import { createDb, createRetentionStore } from '@vision/db';
import { signedIn, testDeps } from './helpers.js';

/**
 * Fixed clock. A row at the cutoff is kept (`<`, not `<=`). A row one millisecond
 * older is purged. A row one millisecond newer is kept. The predicates and the
 * cutoff constants are not under test as values to change: these assertions pin both.
 */
const NOW = 1_800_000_000_000;
const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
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
  'notifications',
  'audit_log',
  'dev_outbox',
  'rate_limits',
  'otp_challenges',
  'view_events',
  'view_stats',
  'viewer_sessions',
  'viewers',
  'share_recipients',
  'shares',
  'videos',
  'sessions',
  'scope_decisions',
  'users',
];

async function ids(sql: string): Promise<string[]> {
  return (await all<{ id: string }>(sql)).map((row) => row.id).sort();
}

beforeEach(async () => {
  await run('UPDATE videos SET current_version_id = NULL, published_version_id = NULL');
  await env.DB.batch(TABLES.map((table) => env.DB.prepare(`DELETE FROM ${table}`)));
  await run(`DELETE FROM settings WHERE key = 'retentionMonths'`);
});

describe('retention cutoff boundary', () => {
  it('pins the cutoff constants the predicates already use', () => {
    expect(OTP_RETENTION_MS).toBe(24 * HOUR);
    expect(RATE_LIMIT_RETENTION_MS).toBe(24 * HOUR);
    expect(DEV_OUTBOX_RETENTION_MS).toBe(7 * DAY);
    expect(READ_NOTIFICATION_RETENTION_MS).toBe(90 * DAY);
    expect(BUYER_RETENTION_MS).toBe(90 * DAY);
    expect(resolveRetentionMonths(undefined)).toBe(24);
    expect(retentionCutoff(NOW, 24)).toBe(Math.round(NOW - 24 * 30.44 * DAY));
  });

  it('keeps an OTP row at the 24-hour cutoff and purges one a millisecond older', async () => {
    const cutoff = NOW - OTP_RETENTION_MS;
    const ins = (id: string, at: number) =>
      run(
        `INSERT INTO otp_challenges (id, purpose, email, code_hash, expires_at, created_at) VALUES (?, 'staff', 'a@example.test', 'h', ?, ?)`,
        id,
        NOW + HOUR,
        at,
      );
    await ins('older', cutoff - 1);
    await ins('exact', cutoff);
    await ins('newer', cutoff + 1);
    await runRetention({ store: createRetentionStore(db) }, NOW);
    expect(await ids('SELECT id FROM otp_challenges')).toEqual(['exact', 'newer']);
  });

  it('keeps a rate-limit window at the 24-hour cutoff and purges one a millisecond older', async () => {
    const cutoff = NOW - RATE_LIMIT_RETENTION_MS;
    const ins = (key: string, at: number) =>
      run(`INSERT INTO rate_limits (key, window_start, count) VALUES (?, ?, 1)`, key, at);
    await ins('older', cutoff - 1);
    await ins('exact', cutoff);
    await ins('newer', cutoff + 1);
    await runRetention({ store: createRetentionStore(db) }, NOW);
    expect(
      (await all<{ key: string }>('SELECT key FROM rate_limits ORDER BY key')).map(
        (row) => row.key,
      ),
    ).toEqual(['exact', 'newer']);
  });

  it('keeps a dev-outbox row at the 7-day cutoff and purges one a millisecond older', async () => {
    const cutoff = NOW - DEV_OUTBOX_RETENTION_MS;
    const ins = (id: string, at: number) =>
      run(
        `INSERT INTO dev_outbox (id, to_email, subject, html, text, created_at) VALUES (?, 'a@example.test', 's', 'h', 't', ?)`,
        id,
        at,
      );
    await ins('older', cutoff - 1);
    await ins('exact', cutoff);
    await ins('newer', cutoff + 1);
    await runRetention({ store: createRetentionStore(db) }, NOW);
    expect(await ids('SELECT id FROM dev_outbox')).toEqual(['exact', 'newer']);
  });

  it('keeps a view event at the retention cutoff and purges one a millisecond older', async () => {
    const cutoff = retentionCutoff(NOW, 24);
    await seedScreening();
    const ins = (id: string, at: number) =>
      run(
        `INSERT INTO view_events (id, share_id, viewer_id, video_id, type, created_at) VALUES (?, 'S1', 'VW1', 'V1', 'open', ?)`,
        id,
        at,
      );
    await ins('older', cutoff - 1);
    await ins('exact', cutoff);
    await ins('newer', cutoff + 1);
    await runRetention({ store: createRetentionStore(db) }, NOW);
    expect(await ids('SELECT id FROM view_events')).toEqual(['exact', 'newer']);
  });

  it('keeps an audit row at the retention cutoff and purges one a millisecond older', async () => {
    const cutoff = retentionCutoff(NOW, 24);
    const ins = (id: string, at: number) =>
      run(
        `INSERT INTO audit_log (id, actor_type, action, created_at) VALUES (?, 'system', 'x', ?)`,
        id,
        at,
      );
    await ins('older', cutoff - 1);
    await ins('exact', cutoff);
    await ins('newer', cutoff + 1);
    await runRetention({ store: createRetentionStore(db) }, NOW);
    expect(await ids(`SELECT id FROM audit_log WHERE action <> 'retention.run'`)).toEqual([
      'exact',
      'newer',
    ]);
  });

  it('keeps a read notification at the 90-day cutoff and purges one a millisecond older', async () => {
    const cutoff = NOW - READ_NOTIFICATION_RETENTION_MS;
    const user = await signedIn(deps, 'admin');
    const ins = (id: string, at: number) =>
      run(
        `INSERT INTO notifications (id, user_id, kind, created_at, read_at) VALUES (?, ?, 'k', ?, ?)`,
        id,
        user.user.id,
        NOW,
        at,
      );
    await ins('older', cutoff - 1);
    await ins('exact', cutoff);
    await ins('newer', cutoff + 1);
    await run(
      `INSERT INTO notifications (id, user_id, kind, created_at, read_at) VALUES ('unread', ?, 'k', ?, NULL)`,
      user.user.id,
      cutoff - DAY,
    );
    await runRetention({ store: createRetentionStore(db) }, NOW);
    expect(await ids('SELECT id FROM notifications')).toEqual(['exact', 'newer', 'unread']);
  });

  it('keeps buyer rows exactly at 90 days, purges one millisecond older, and counts the same boundary', async () => {
    const cutoff = NOW - BUYER_RETENTION_MS;
    await seedScreening();
    await run(
      `INSERT INTO viewers (id, share_id, email, domain, origin, first_verified_at, last_seen_at) VALUES ('VW-OLD', 'S1', 'older@example.test', 'example.test', 'forward', 1, 1)`,
    );
    await run(
      `INSERT INTO share_questions (id, share_id, viewer_id, body, status, created_at) VALUES
       ('Q-OLDER', 'S1', 'VW-OLD', 'synthetic older', 'open', ?),
       ('Q-EXACT', 'S1', 'VW1', 'synthetic exact', 'open', ?),
       ('Q-NEWER', 'S1', 'VW1', 'synthetic newer', 'open', ?)`,
      cutoff - 1,
      cutoff,
      cutoff + 1,
    );
    await run(
      `INSERT INTO assumption_entries (id, share_id, viewer_id, assumption_id, value, unit, first_stored_at) VALUES
       ('E-OLDER', 'S1', 'VW-OLD', 'days', 1, 'days', ?),
       ('E-EXACT', 'S1', 'VW1', 'days', 2, 'days', ?),
       ('E-NEWER', 'S1', 'VW1', 'hours', 3, 'hours', ?)`,
      cutoff - 1,
      cutoff,
      cutoff + 1,
    );
    await run(
      `INSERT INTO calculator_opens (share_id, viewer_id, first_stored_at) VALUES ('S1', 'VW-OLD', ?), ('S1', 'VW1', ?)`,
      cutoff - 1,
      cutoff,
    );
    await run(
      `INSERT INTO champion_briefs (id, share_id, viewer_id, status, body, first_stored_at) VALUES
       ('B-OLDER', 'S1', 'VW-OLD', 'draft', 'synthetic older brief', ?),
       ('B-EXACT', 'S1', 'VW1', 'draft', 'synthetic exact brief', ?)`,
      cutoff - 1,
      cutoff,
    );
    const clocks: [string, string, number][] = [
      ['question', 'VW-OLD:Q-OLDER', cutoff - 1],
      ['question', 'VW1:Q-EXACT', cutoff],
      ['question', 'VW1:Q-NEWER', cutoff + 1],
      ['entry', 'S1:VW-OLD:days', cutoff - 1],
      ['entry', 'S1:VW1:days', cutoff],
      ['entry', 'S1:VW1:hours', cutoff + 1],
      ['open', 'S1:VW-OLD', cutoff - 1],
      ['open', 'S1:VW1', cutoff],
      ['brief', 'S1:VW-OLD', cutoff - 1],
      ['brief', 'S1:VW1', cutoff],
      ['question', 'missing:older', cutoff - 1],
      ['question', 'missing:exact', cutoff],
    ];
    for (const [kind, key, at] of clocks) {
      await run(
        `INSERT INTO buyer_content_clock (kind, key, first_stored_at) VALUES (?, ?, ?)`,
        kind,
        key,
        at,
      );
    }

    const store = createRetentionStore(db);
    const backlog = await store.observeBuyerBacklog(cutoff);
    const byConcern = Object.fromEntries(backlog.map((row) => [row.concern, row]));
    for (const concern of ['questions', 'entries', 'opens', 'briefs', 'clocks'] as const) {
      expect(byConcern[concern]?.leftover, concern).toBe(1);
      expect(byConcern[concern]?.oldest, concern).toBe(cutoff - 1);
    }

    await runRetention({ store }, NOW);

    expect(await ids('SELECT id FROM share_questions')).toEqual(['Q-EXACT', 'Q-NEWER']);
    expect(await ids('SELECT id FROM assumption_entries')).toEqual(['E-EXACT', 'E-NEWER']);
    expect(
      (await all<{ viewer_id: string }>('SELECT viewer_id FROM calculator_opens')).map(
        (row) => row.viewer_id,
      ),
    ).toEqual(['VW1']);
    expect(await ids('SELECT id FROM champion_briefs')).toEqual(['B-EXACT']);
    expect(
      (
        await all<{ kind: string; key: string }>(
          'SELECT kind, key FROM buyer_content_clock ORDER BY kind, key',
        )
      ).map((row) => `${row.kind}:${row.key}`),
    ).toEqual([
      'brief:S1:VW1',
      'entry:S1:VW1:days',
      'entry:S1:VW1:hours',
      'open:S1:VW1',
      'question:VW1:Q-EXACT',
      'question:VW1:Q-NEWER',
      'question:missing:exact',
    ]);
  });

  it('purges due buyer rows for every viewer; the tables have no tenant column and the purge is global', async () => {
    for (const table of [
      'share_questions',
      'assumption_entries',
      'calculator_opens',
      'champion_briefs',
      'buyer_content_clock',
    ]) {
      const cols = await all<{ name: string }>(`SELECT name FROM pragma_table_info('${table}')`);
      expect(
        cols.map((col) => col.name),
        table,
      ).not.toContain('tenant_id');
    }
    const cutoff = NOW - BUYER_RETENTION_MS;
    await seedScreening();
    await run(
      `INSERT INTO shares (id, token_hash, created_by, created_at) VALUES ('S2', 'h2', ?, 1)`,
      (await all<{ created_by: string }>('SELECT created_by FROM shares WHERE id = ?', 'S1'))[0]!
        .created_by,
    );
    await run(
      `INSERT INTO viewers (id, share_id, email, domain, origin, first_verified_at, last_seen_at) VALUES ('VW2', 'S2', 'second@example.test', 'example.test', 'invited', 1, 1)`,
    );
    await run(
      `INSERT INTO share_questions (id, share_id, viewer_id, body, status, created_at) VALUES
       ('Q1', 'S1', 'VW1', 'synthetic one', 'open', ?),
       ('Q2', 'S2', 'VW2', 'synthetic two', 'open', ?)`,
      cutoff - 1,
      cutoff - 1,
    );
    await runRetention({ store: createRetentionStore(db) }, NOW);
    expect(await ids('SELECT id FROM share_questions')).toEqual([]);
  });

  it('keeps an abandoned upload at the 7-day cutoff and purges one a millisecond older', async () => {
    const cutoff = NOW - ABANDONED_UPLOAD_RETENTION_MS;
    await run('DELETE FROM uploads');
    const ins = (id: string, at: number, completed: number | null) =>
      run(
        `INSERT INTO uploads (id, kind, key, r2_upload_id, filename, created_by, created_at, completed_at) VALUES (?, 'final', ?, ?, 'clip.mp4', NULL, ?, ?)`,
        id,
        `key-${id}`,
        `r2-${id}`,
        at,
        completed,
      );
    await ins('older', cutoff - 1, null);
    await ins('exact', cutoff, null);
    await ins('newer', cutoff + 1, null);
    await ins('done', cutoff - DAY, NOW);
    await runRetention({ store: createRetentionStore(db) }, NOW);
    expect(await ids('SELECT id FROM uploads')).toEqual(['done', 'exact', 'newer']);
  });

  it('keeps a screening that ended exactly at the retention cutoff and anonymises one a millisecond earlier', async () => {
    const cutoff = retentionCutoff(NOW, 24);
    const user = await signedIn(deps, 'admin');
    const share = (id: string, ended: number) =>
      run(
        `INSERT INTO shares (id, token_hash, created_by, created_at, expires_at) VALUES (?, ?, ?, 1, ?)`,
        id,
        `h-${id}`,
        user.user.id,
        ended,
      );
    await share('S-EXACT', cutoff);
    await share('S-OLDER', cutoff - 1);
    await share('S-NEWER', cutoff + 1);
    for (const id of ['S-EXACT', 'S-OLDER', 'S-NEWER']) {
      await run(
        `INSERT INTO viewers (id, share_id, email, domain, origin, first_verified_at, last_seen_at) VALUES (?, ?, 'viewer@example.test', 'example.test', 'invited', 1, 1)`,
        `VW-${id}`,
        id,
      );
      await run(
        `INSERT INTO share_recipients (share_id, email, invited_at) VALUES (?, 'viewer@example.test', 1)`,
        id,
      );
    }
    await runRetention({ store: createRetentionStore(db) }, NOW);
    const emails = await all<{ id: string; email: string }>(
      'SELECT id, email FROM viewers ORDER BY id',
    );
    const byId = Object.fromEntries(emails.map((row) => [row.id, row.email]));
    expect(byId['VW-S-EXACT']).toBe('viewer@example.test');
    expect(byId['VW-S-NEWER']).toBe('viewer@example.test');
    expect(byId['VW-S-OLDER']).toBe('erased:VW-S-OLDER');
    expect(
      (
        await all<{ share_id: string }>('SELECT share_id FROM share_recipients ORDER BY share_id')
      ).map((row) => row.share_id),
    ).toEqual(['S-EXACT', 'S-NEWER']);
  });

  it('keeps a scope decision at 902 days and at 901 days 23 hours, and purges one a second older', async () => {
    expect(SCOPE_DECISION_RETENTION_MS).toBe(902 * DAY);
    const user = await signedIn(deps, 'admin');
    const young = NOW - (901 * DAY + 23 * HOUR);
    const exact = NOW - 902 * DAY;
    const older = NOW - (902 * DAY + 1000);
    const ins = (id: string, at: number) =>
      run(
        `INSERT INTO scope_decisions (id, user_id, inputs, mapping_version, result, reason, computed_at) VALUES (?, ?, '{}', 1, '{}', NULL, ?)`,
        id,
        user.user.id,
        at,
      );
    await ins('young', young);
    await ins('exact', exact);
    await ins('older', older);
    await runRetention({ store: createRetentionStore(db) }, NOW);
    expect(await ids('SELECT id FROM scope_decisions')).toEqual(['exact', 'young']);
  });

  it('indexes scope_decisions by the decision time the purge filters on', async () => {
    const names = (
      await all<{ name: string }>(
        `SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = 'scope_decisions'`,
      )
    ).map((row) => row.name);
    expect(names).toContain('idx_scope_decisions_computed_at');
  });
});

async function seedScreening() {
  const user = await signedIn(deps, 'admin');
  await run(
    `INSERT INTO videos (id, title, status, created_at, updated_at) VALUES ('V1', 'Synthetic', 'published', 1, 1)`,
  );
  await run(
    `INSERT INTO shares (id, token_hash, created_by, created_at) VALUES ('S1', 'h1', ?, 1)`,
    user.user.id,
  );
  await run(
    `INSERT INTO viewers (id, share_id, email, domain, origin, first_verified_at, last_seen_at) VALUES ('VW1', 'S1', 'exact@example.test', 'example.test', 'invited', 1, 1)`,
  );
  return user;
}
