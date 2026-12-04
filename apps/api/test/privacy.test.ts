import { env } from 'cloudflare:test';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { runRetention, safeFilename, UPLOAD_TENANT_ID, versionSourceKey } from '@vision/core';
import { createDb, createRetentionStore, privacy, problemRoom } from '@vision/db';
import { call, signedIn, testApp, testDeps } from './helpers.js';

type Export = Record<string, unknown> & {
  viewers: unknown[];
  viewEvents: { id: string }[];
  rateLimitKeys: number;
  [k: string]: unknown;
};
const NOW = 1_800_000_000_000;
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const MONTH = 30.44 * DAY;
const clock = { now: () => NOW };
const deps = testDeps({ clock });
const app = testApp({ ...deps });

function jobKey(email: string) {
  return privacy.eraseJobKey(deps.config.secrets.otpPepper, email, UPLOAD_TENANT_ID);
}
const db = createDb(env.DB);

const VICTIM = 'jane.doe@client.com';
const OTHER = 'sam.other@client.com';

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
const count = async (table: string) =>
  (await env.DB.prepare(`SELECT COUNT(*) AS n FROM ${table}`).first<{ n: number }>())!.n;

let admin: { cookie: string; user: { id: string; email: string } };
let member: { cookie: string; user: { id: string; email: string } };

const TABLES = [
  'privacy_erase_jobs',
  'assumption_entries',
  'calculator_opens',
  'champion_briefs',
  'buyer_content_clock',
  'proof_bindings',
  'problem_templates',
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
  'share_items',
  'shares',
  'video_versions',
  'videos',
  'sessions',
  'upload_aborts',
  'uploads',
  'users',
];

/** Two screenings; VICTIM is a viewer of both (invited on s1, a forward on s2), OTHER only of s1. */
async function seed() {
  await run('UPDATE videos SET current_version_id = NULL, published_version_id = NULL');
  await env.DB.batch(TABLES.map((t) => env.DB.prepare(`DELETE FROM ${t}`)));
  admin = await signedIn(deps, 'admin');
  member = await signedIn(deps, 'member');
  const by = admin.user.id;
  await run(
    `INSERT INTO videos (id, title, status, created_at, updated_at) VALUES ('V1', 'Demo', 'published', 1, 1)`,
  );
  for (const s of ['S1', 'S2']) {
    await run(
      `INSERT INTO shares (id, token_hash, created_by, title, created_at) VALUES (?, ?, ?, ?, 1)`,
      s,
      `hash-${s}`,
      by,
      `Screening ${s}`,
    );
  }
  const viewer = (id: string, share: string, email: string, origin: string) =>
    run(
      `INSERT INTO viewers (id, share_id, email, domain, origin, first_verified_at, last_seen_at) VALUES (?, ?, ?, ?, ?, 10, 20)`,
      id,
      share,
      email,
      email.split('@')[1],
      origin,
    );
  await viewer('VW1', 'S1', VICTIM, 'invited');
  await viewer('VW2', 'S2', VICTIM, 'forward');
  await viewer('VW3', 'S1', OTHER, 'invited');
  for (const [i, v, s] of [
    [1, 'VW1', 'S1'],
    [2, 'VW1', 'S1'],
    [3, 'VW2', 'S2'],
    [4, 'VW3', 'S1'],
  ] as const) {
    await run(
      `INSERT INTO view_events (id, share_id, viewer_id, video_id, type, position_ms, watched_ms, created_at) VALUES (?, ?, ?, 'V1', 'play', 0, 0, ?)`,
      `E${i}`,
      s,
      v,
      NOW - DAY,
    );
  }
  for (const [v, s, opens] of [
    ['VW1', 'S1', 3],
    ['VW2', 'S2', 1],
    ['VW3', 'S1', 2],
  ] as const) {
    await run(
      `INSERT INTO view_stats (share_id, viewer_id, video_id, opens, plays, watched_ms, max_position_ms, completed, last_at) VALUES (?, ?, 'V1', ?, 1, 5000, 4000, 0, 20)`,
      s,
      v,
      opens,
    );
  }
  for (const [h, v, s] of [
    ['sess-a', 'VW1', 'S1'],
    ['sess-b', 'VW3', 'S1'],
  ] as const) {
    await run(
      `INSERT INTO viewer_sessions (id_hash, viewer_id, share_id, expires_at, created_at) VALUES (?, ?, ?, ?, 1)`,
      h,
      v,
      s,
      NOW + DAY,
    );
  }
  await run(
    `INSERT INTO share_recipients (share_id, email, invited_at) VALUES ('S1', ?, 5), ('S1', ?, 5)`,
    VICTIM,
    OTHER,
  );
  await run(
    `INSERT INTO otp_challenges (id, purpose, email, share_id, code_hash, attempts, expires_at, consumed_at, created_at) VALUES
     ('O1', 'viewer', ?, 'S1', 'SECRETHASH', 1, ?, NULL, ?), ('O2', 'viewer', ?, 'S1', 'x', 0, ?, NULL, ?)`,
    VICTIM,
    NOW + HOUR,
    NOW - HOUR,
    OTHER,
    NOW + HOUR,
    NOW - HOUR,
  );
  await run(
    `INSERT INTO rate_limits (key, window_start, count) VALUES (?, ?, 2), (?, ?, 1), ('otp:ip:1.2.3.0/24', ?, 4)`,
    `otp:viewer:S1:${VICTIM}`,
    NOW,
    `otp:email:${VICTIM}`,
    NOW,
    NOW,
  );
  await run(
    `INSERT INTO notifications (id, user_id, kind, payload, created_at) VALUES
     ('N1', ?, 'share_forwarded', ?, 1), ('N2', ?, 'share_forwarded', ?, 1), ('N3', ?, 'video_ready', '{"videoId":"V1"}', 1)`,
    by,
    JSON.stringify({ shareId: 'S2', viewerId: 'VW2', email: VICTIM, domain: 'client.com' }),
    by,
    JSON.stringify({ shareId: 'S1', viewerId: 'VW3', email: OTHER, domain: 'client.com' }),
    by,
  );
  await run(
    `INSERT INTO dev_outbox (id, to_email, subject, html, text, created_at) VALUES
     ('M1', ?, 'Your code', '<p>123456</p>', '123456', ?), ('M2', ?, 'Code', '<p>1</p>', '1', ?), ('M3', ?, 'Forward', '<p>x</p>', ?, ?)`,
    VICTIM,
    NOW,
    OTHER,
    NOW,
    'sender.name@mantu.com',
    `${VICTIM} opened your screening`,
    NOW,
  );
  await run(
    `INSERT INTO audit_log (id, actor_type, action, target_type, target_id, metadata, created_at) VALUES
     ('A1', 'user', 'share.create', 'share', 'S1', ?, ?), ('A2', 'user', 'share.create', 'share', 'S2', '{"n":1}', ?)`,
    JSON.stringify({ note: `sent to ${VICTIM}` }),
    NOW,
    NOW,
  );
  // Mixed case: stored as typed by someone, still the same person.
  await run(
    `INSERT INTO audit_log (id, actor_type, action, target_type, target_id, metadata, created_at) VALUES ('A3', 'user', 'share.create', 'share', 'S1', ?, ?)`,
    JSON.stringify({ note: 'Sent to Jane.Doe@Client.com today' }),
    NOW,
  );
  await run(
    `INSERT INTO notifications (id, user_id, kind, payload, created_at) VALUES ('N4', ?, 'share_forwarded', ?, 1)`,
    by,
    JSON.stringify({ email: 'Jane.Doe@Client.com', domain: 'Client.com' }),
  );
}

beforeAll(async () => {
  const sql = await all<{ name: string }>(`SELECT name FROM sqlite_master WHERE type = 'table'`);
  expect(sql.length).toBeGreaterThan(10);
});

/** Every text column of every table, searched for `needle` (case-insensitively). */
async function tablesMentioning(needle: string) {
  const tables = await all<{ name: string }>(
    `SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%' AND name NOT LIKE 'd1_%' AND name NOT LIKE 'search_fts%'`,
  );
  const hits: string[] = [];
  for (const { name } of tables) {
    const cols = await all<{ name: string; type: string }>(
      `SELECT name, type FROM pragma_table_info('${name}')`,
    );
    for (const col of cols.filter((c) => /text|char|clob|json/i.test(c.type))) {
      const found = await env.DB.prepare(
        `SELECT COUNT(*) AS n FROM ${name} WHERE instr(lower("${col.name}"), ?) > 0`,
      )
        .bind(needle.toLowerCase())
        .first<{ n: number }>();
      if (found!.n > 0) hits.push(`${name}.${col.name}`);
    }
  }
  return hits;
}

describe('retention job (D1)', () => {
  beforeEach(async () => {
    await env.DB.batch(TABLES.map((t) => env.DB.prepare(`DELETE FROM ${t}`)));
  });

  it('deletes OTP codes 25 h old and keeps those 23 h old', async () => {
    const ins = (id: string, age: number) =>
      run(
        `INSERT INTO otp_challenges (id, purpose, email, code_hash, expires_at, created_at) VALUES (?, 'staff', 'a@mantu.com', 'h', ?, ?)`,
        id,
        NOW - age + 600_000,
        NOW - age,
      );
    await ins('OLD', 25 * HOUR);
    await ins('NEW', 23 * HOUR);
    const result = await runRetention({ store: createRetentionStore(db) }, NOW);
    expect(result.otpChallenges).toBe(1);
    expect((await all<{ id: string }>('SELECT id FROM otp_challenges')).map((r) => r.id)).toEqual([
      'NEW',
    ]);
  });

  it('deletes view events and audit rows past retention while view_stats totals stay', async () => {
    const admin = await signedIn(deps, 'admin');
    await run(
      `INSERT INTO videos (id, title, status, created_at, updated_at) VALUES ('V1', 'D', 'published', 1, 1)`,
    );
    await run(
      `INSERT INTO shares (id, token_hash, created_by, created_at) VALUES ('S1', 'h', ?, 1)`,
      admin.user.id,
    );
    await run(
      `INSERT INTO viewers (id, share_id, email, domain, origin, first_verified_at, last_seen_at) VALUES ('VW1', 'S1', 'a@b.com', 'b.com', 'invited', 1, 1)`,
    );
    await run(
      `INSERT INTO view_stats (share_id, viewer_id, video_id, opens, plays, watched_ms, max_position_ms, completed, last_at) VALUES ('S1', 'VW1', 'V1', 7, 3, 9000, 8000, 1, 1)`,
    );
    const ev = (id: string, at: number) =>
      run(
        `INSERT INTO view_events (id, share_id, viewer_id, video_id, type, created_at) VALUES (?, 'S1', 'VW1', 'V1', 'open', ?)`,
        id,
        at,
      );
    await ev('OLD', NOW - 25 * MONTH);
    await ev('NEW', NOW - 23 * MONTH);
    const aud = (id: string, at: number) =>
      run(
        `INSERT INTO audit_log (id, actor_type, action, created_at) VALUES (?, 'system', 'x', ?)`,
        id,
        at,
      );
    await aud('AOLD', NOW - 25 * MONTH);
    await aud('ANEW', NOW - 23 * MONTH);

    const result = await runRetention({ store: createRetentionStore(db) }, NOW);
    expect(result.viewEvents).toBe(1);
    expect(result.auditLog).toBe(1);
    expect((await all<{ id: string }>('SELECT id FROM view_events')).map((r) => r.id)).toEqual([
      'NEW',
    ]);
    const auditLeft = await all<{ id: string; action: string }>('SELECT id, action FROM audit_log');
    expect(auditLeft.filter((row) => row.action !== 'retention.run').map((row) => row.id)).toEqual([
      'ANEW',
    ]);
    expect(auditLeft.filter((row) => row.action === 'retention.run')).toHaveLength(1);
    expect(await all('SELECT opens, plays, watched_ms FROM view_stats')).toEqual([
      { opens: 7, plays: 3, watched_ms: 9000 },
    ]);
  });

  it('honours a shorter retentionMonths setting', async () => {
    await run(
      `INSERT INTO settings (key, value) VALUES ('retentionMonths', '6') ON CONFLICT (key) DO UPDATE SET value = '6'`,
    );
    await run(
      `INSERT INTO audit_log (id, actor_type, action, created_at) VALUES ('A7', 'system', 'x', ?), ('A5', 'system', 'x', ?)`,
      NOW - 7 * MONTH,
      NOW - 5 * MONTH,
    );
    await runRetention({ store: createRetentionStore(db) }, NOW);
    await run(`DELETE FROM settings WHERE key = 'retentionMonths'`);
    const auditLeft = await all<{ id: string; action: string }>('SELECT id, action FROM audit_log');
    expect(auditLeft.filter((row) => row.action !== 'retention.run').map((row) => row.id)).toEqual([
      'A5',
    ]);
    expect(auditLeft.filter((row) => row.action === 'retention.run')).toHaveLength(1);
  });

  it('purges uploads never completed after 7 days, with their storage upload, and keeps the rest', async () => {
    const aborted: string[] = [];
    const storage = {
      abortMultipart: (key: string) => {
        aborted.push(key);
        return Promise.resolve();
      },
    };
    const upload = (id: string, createdAt: number, completedAt: number | null) =>
      run(
        `INSERT INTO uploads (id, kind, key, r2_upload_id, filename, created_by, created_at, completed_at) VALUES (?, 'final', ?, ?, 'Globex-demo.mp4', NULL, ?, ?)`,
        id,
        `key-${id}`,
        `r2-${id}`,
        createdAt,
        completedAt,
      );
    await upload('old-open', NOW - 8 * DAY, null);
    await upload('new-open', NOW - 6 * DAY, null);
    await upload('old-done', NOW - 30 * DAY, NOW - 29 * DAY);
    const r = await runRetention({ store: createRetentionStore(db), storage }, NOW);
    expect(r.abandonedUploads).toBe(1);
    expect(aborted).toEqual(['key-old-open']);
    expect(
      (await all<{ id: string }>('SELECT id FROM uploads ORDER BY id')).map((x) => x.id),
    ).toEqual(['new-open', 'old-done']);
  });

  it('purges expired and idle sessions, expired viewer sessions, old rate limits, dev outbox and read notifications', async () => {
    const live = await signedIn(deps, 'admin');
    await run('DELETE FROM sessions');
    const sess = (h: string, expires: number, seen: number) =>
      run(
        `INSERT INTO sessions (id_hash, user_id, created_at, last_seen_at, expires_at) VALUES (?, ?, 1, ?, ?)`,
        h,
        live.user.id,
        seen,
        expires,
      );
    await sess('live', NOW + DAY, NOW - HOUR);
    await sess('expired', NOW, NOW - HOUR);
    await sess('idle', NOW + DAY, NOW - 9 * HOUR);
    await run(
      `INSERT INTO videos (id, title, status, created_at, updated_at) VALUES ('V1', 'D', 'published', 1, 1)`,
    );
    await run(
      `INSERT INTO shares (id, token_hash, created_by, created_at) VALUES ('S1', 'h', ?, 1)`,
      live.user.id,
    );
    await run(
      `INSERT INTO viewers (id, share_id, email, domain, origin, first_verified_at, last_seen_at) VALUES ('VW1', 'S1', 'a@b.com', 'b.com', 'invited', 1, 1)`,
    );
    await run(
      `INSERT INTO viewer_sessions (id_hash, viewer_id, share_id, expires_at, created_at) VALUES ('vs-live', 'VW1', 'S1', ?, 1), ('vs-old', 'VW1', 'S1', ?, 1)`,
      NOW + DAY,
      NOW,
    );
    await run(
      `INSERT INTO rate_limits (key, window_start, count) VALUES ('new', ?, 1), ('old:a@b.com', ?, 1)`,
      NOW - 23 * HOUR,
      NOW - 25 * HOUR,
    );
    await run(
      `INSERT INTO dev_outbox (id, to_email, subject, html, text, created_at) VALUES ('new', 'a@b.com', 's', 'h', 't', ?), ('old', 'a@b.com', 's', 'h', 't', ?)`,
      NOW - 6 * DAY,
      NOW - 8 * DAY,
    );
    await run(
      `INSERT INTO notifications (id, user_id, kind, created_at, read_at) VALUES ('unread', ?, 'k', 1, NULL), ('read-new', ?, 'k', 1, ?), ('read-old', ?, 'k', 1, ?)`,
      live.user.id,
      live.user.id,
      NOW - 89 * DAY,
      live.user.id,
      NOW - 91 * DAY,
    );
    const r = await runRetention({ store: createRetentionStore(db) }, NOW);
    expect(r).toMatchObject({
      sessions: 2,
      viewerSessions: 1,
      rateLimits: 1,
      devOutbox: 1,
      readNotifications: 1,
    });
    const ids = async (sql: string) => (await all<{ k: string }>(sql)).map((x) => x.k).sort();
    expect(await ids('SELECT id_hash AS k FROM sessions')).toEqual(['live']);
    expect(await ids('SELECT id_hash AS k FROM viewer_sessions')).toEqual(['vs-live']);
    expect(await ids('SELECT key AS k FROM rate_limits')).toEqual(['new']);
    expect(await ids('SELECT id AS k FROM dev_outbox')).toEqual(['new']);
    expect(await ids('SELECT id AS k FROM notifications')).toEqual(['read-new', 'unread']);
  });

  describe('viewer and invite-list retention (screenings that ended)', () => {
    // Shares: ended-old (expired 25 months ago), ended-recent (expired 23 months ago), revoked-old, open (never expires),
    // and revoked-old-but-expiry-later (the earlier of the two ends it).
    const setup = async () => {
      const u = await signedIn(deps, 'admin');
      await run(
        `INSERT INTO videos (id, title, status, created_at, updated_at) VALUES ('V1', 'D', 'published', 1, 1)`,
      );
      const share = (id: string, expires: number | null, revoked: number | null) =>
        run(
          `INSERT INTO shares (id, token_hash, created_by, created_at, expires_at, revoked_at) VALUES (?, ?, ?, 1, ?, ?)`,
          id,
          `h-${id}`,
          u.user.id,
          expires,
          revoked,
        );
      await share('S-OLD', NOW - 25 * MONTH, null);
      await share('S-RECENT', NOW - 23 * MONTH, null);
      await share('S-REVOKED', null, NOW - 26 * MONTH);
      await share('S-OPEN', null, null);
      await share('S-EARLY', NOW + 5 * DAY, NOW - 27 * MONTH);
      for (const id of ['S-OLD', 'S-RECENT', 'S-REVOKED', 'S-OPEN', 'S-EARLY']) {
        await run(
          `INSERT INTO viewers (id, share_id, email, domain, origin, first_verified_at, last_seen_at) VALUES (?, ?, 'jane@client.com', 'client.com', 'invited', 1, 1)`,
          `VW-${id}`,
          id,
        );
        await run(
          `INSERT INTO share_recipients (share_id, email, invited_at) VALUES (?, 'jane@client.com', 1), (?, 'ann@client.com', 1)`,
          id,
          id,
        );
        await run(
          `INSERT INTO viewer_sessions (id_hash, viewer_id, share_id, expires_at, created_at) VALUES (?, ?, ?, ?, 1)`,
          `vs-${id}`,
          `VW-${id}`,
          id,
          NOW + DAY,
        );
        await run(
          `INSERT INTO view_stats (share_id, viewer_id, video_id, opens, plays, watched_ms, max_position_ms, completed, last_at) VALUES (?, ?, 'V1', 4, 2, 9000, 8000, 1, 1)`,
          id,
          `VW-${id}`,
        );
      }
    };

    it('anonymises viewers and deletes invite lists and sessions of screenings ended past retention, keeping totals', async () => {
      await setup();
      const r = await runRetention({ store: createRetentionStore(db) }, NOW);
      expect(r).toMatchObject({ viewersAnonymised: 3, shareRecipients: 6, endedShareSessions: 3 });

      const viewers = await all<{ share_id: string; email: string; domain: string }>(
        'SELECT share_id, email, domain FROM viewers ORDER BY share_id',
      );
      const byShare = Object.fromEntries(viewers.map((v) => [v.share_id, v]));
      for (const id of ['S-OLD', 'S-REVOKED', 'S-EARLY']) {
        expect(byShare[id]).toMatchObject({ email: `erased:VW-${id}`, domain: 'erased' });
      }
      for (const id of ['S-RECENT', 'S-OPEN']) {
        expect(byShare[id]).toMatchObject({ email: 'jane@client.com', domain: 'client.com' });
      }
      expect(
        (
          await all<{ share_id: string }>(
            'SELECT DISTINCT share_id FROM share_recipients ORDER BY share_id',
          )
        ).map((x) => x.share_id),
      ).toEqual(['S-OPEN', 'S-RECENT']);
      expect(
        (
          await all<{ share_id: string }>('SELECT share_id FROM viewer_sessions ORDER BY share_id')
        ).map((x) => x.share_id),
      ).toEqual(['S-OPEN', 'S-RECENT']);
      // Aggregate totals are kept for every viewer, anonymised or not.
      expect(await count('view_stats')).toBe(5);
    });

    it('is idempotent and never touches an already erased viewer', async () => {
      await setup();
      await run(`UPDATE viewers SET email = 'erased', domain = 'erased' WHERE id = 'VW-S-OLD'`);
      const first = await runRetention({ store: createRetentionStore(db) }, NOW);
      expect(first.viewersAnonymised).toBe(2);
      expect(
        (await all<{ email: string }>(`SELECT email FROM viewers WHERE id = 'VW-S-OLD'`))[0]?.email,
      ).toBe('erased');
      const second = await runRetention({ store: createRetentionStore(db) }, NOW);
      expect(second).toMatchObject({
        viewersAnonymised: 0,
        shareRecipients: 0,
        endedShareSessions: 0,
      });
    });

    it('follows the retention setting', async () => {
      await setup();
      await run(
        `INSERT INTO settings (key, value) VALUES ('retentionMonths', '24') ON CONFLICT (key) DO NOTHING`,
      );
      await run(`UPDATE settings SET value = '6' WHERE key = 'retentionMonths'`);
      const r = await runRetention({ store: createRetentionStore(db) }, NOW);
      await run(`DELETE FROM settings WHERE key = 'retentionMonths'`);
      expect(r.viewersAnonymised).toBe(4); // S-RECENT (23 months) now counts as past retention too
    });
  });

  it('removes more rows than one batch in a single run', async () => {
    const rows = Array.from({ length: 1200 }, (_, i) =>
      env.DB.prepare(`INSERT INTO rate_limits (key, window_start, count) VALUES (?, ?, 1)`).bind(
        `k${i}`,
        NOW - 2 * DAY,
      ),
    );
    for (let i = 0; i < rows.length; i += 100) await env.DB.batch(rows.slice(i, i + 100));
    const r = await runRetention({ store: createRetentionStore(db) }, NOW);
    expect(r.rateLimits).toBe(1200);
    expect(await count('rate_limits')).toBe(0);
  });
});

describe('POST /api/admin/privacy/export', () => {
  beforeEach(seed);
  const exportFor = (email: string, cookie = admin.cookie) =>
    call(app, 'POST', '/api/admin/privacy/export', { cookie, json: { email } });

  it('returns everything held for the address as a no-store attachment', async () => {
    const res = await exportFor(' Jane.Doe@Client.com ');
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(res.headers.get('content-disposition')).toBe(
      'attachment; filename="vision-export.json"',
    );
    const body = (await res.json()) as Export;
    expect(body.email).toBe(VICTIM);
    expect(body.viewers).toHaveLength(2);
    expect(body.viewers).toContainEqual({
      id: 'VW1',
      shareId: 'S1',
      shareTitle: 'Screening S1',
      origin: 'invited',
      firstVerifiedAt: 10,
      lastSeenAt: 20,
    });
    expect(body.viewEvents.map((e: { id: string }) => e.id).sort()).toEqual(['E1', 'E2', 'E3']);
    expect(body.viewStats).toHaveLength(2);
    expect(body.shareRecipients).toEqual([
      { shareId: 'S1', shareTitle: 'Screening S1', invitedAt: 5 },
    ]);
    expect(body.otpChallenges).toEqual([
      {
        id: 'O1',
        purpose: 'viewer',
        createdAt: NOW - HOUR,
        expiresAt: NOW + HOUR,
        consumedAt: null,
      },
    ]);
    expect(body.rateLimitKeys).toBe(2);
    expect(body.notifications).toEqual([
      { id: 'N1', kind: 'share_forwarded' },
      { id: 'N4', kind: 'share_forwarded' },
    ]);
    expect(body.auditMentions).toEqual([
      { id: 'A1', action: 'share.create' },
      { id: 'A3', action: 'share.create' },
    ]);
    expect(JSON.stringify(body)).not.toContain('SECRETHASH');
    expect(JSON.stringify(body)).not.toContain(OTHER);
  });

  it('audits privacy.export with a hash of the address, never the address', async () => {
    await exportFor(VICTIM);
    const [row] = await all<{ metadata: string; actor_id: string }>(
      `SELECT metadata, actor_id FROM audit_log WHERE action = 'privacy.export'`,
    );
    expect(row?.actor_id).toBe(admin.user.id);
    expect(JSON.parse(row!.metadata)).toEqual({ emailSha256: await jobKey(VICTIM) });
    expect(JSON.parse(row!.metadata).emailSha256).not.toBe(VICTIM);
    expect(row!.metadata).not.toContain('jane');
  });

  it('is empty (not an error) for an unknown address and 400 for an invalid one', async () => {
    const empty = (await (await exportFor('nobody@client.com')).json()) as Export;
    expect(empty.viewers).toEqual([]);
    expect(empty.rateLimitKeys).toBe(0);
    expect((await exportFor('not-an-email')).status).toBe(200);
    expect((await exportFor('')).status).toBe(400);
    expect((await exportFor('x'.repeat(1025))).status).toBe(400);
  });

  it('does not serve the address in a URL: GET is not an export', async () => {
    const res = await call(app, 'GET', `/api/admin/privacy/export?email=${VICTIM}`, {
      cookie: admin.cookie,
    });
    expect(res.status).toBe(404);
  });

  it('is admin-only', async () => {
    expect((await exportFor(VICTIM, member.cookie)).status).toBe(403);
    expect(
      (await call(app, 'POST', '/api/admin/privacy/export', { json: { email: VICTIM } })).status,
    ).toBe(401);
  });
});

describe('POST /api/admin/privacy/erase', () => {
  beforeEach(seed);
  const erase = (json: unknown, cookie = admin.cookie) =>
    call(app, 'POST', '/api/admin/privacy/erase', { cookie, json });

  it('leaves the address in no table, keeps the other person intact and the totals equal', async () => {
    expect(await tablesMentioning(VICTIM)).not.toEqual([]);
    const totals = () =>
      all(
        `SELECT share_id, SUM(opens) AS opens, SUM(plays) AS plays, SUM(watched_ms) AS watched, COUNT(*) AS rows FROM view_stats GROUP BY share_id ORDER BY share_id`,
      );
    const before = await totals();

    const res = await erase({ email: VICTIM, confirm: VICTIM });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ erased: true, viewers: 2 });

    expect(await tablesMentioning(VICTIM)).toEqual([]);
    expect(await totals()).toEqual(before);
    expect(await all(`SELECT id, email, domain, origin FROM viewers ORDER BY id`)).toEqual([
      { id: 'VW1', email: 'erased', domain: 'erased', origin: 'invited' },
      { id: 'VW2', email: 'erased', domain: 'erased', origin: 'forward' },
      { id: 'VW3', email: OTHER, domain: 'client.com', origin: 'invited' },
    ]);
    expect((await all<{ id: string }>('SELECT id FROM view_events')).map((r) => r.id)).toEqual([
      'E4',
    ]);
    expect(
      (await all<{ id_hash: string }>('SELECT id_hash FROM viewer_sessions')).map((r) => r.id_hash),
    ).toEqual(['sess-b']);
    expect(
      (await all<{ email: string }>('SELECT email FROM share_recipients')).map((r) => r.email),
    ).toEqual([OTHER]);
    expect((await all<{ id: string }>('SELECT id FROM otp_challenges')).map((r) => r.id)).toEqual([
      'O2',
    ]);
    expect(
      (await all<{ key: string }>('SELECT key FROM rate_limits ORDER BY key')).map((r) => r.key),
    ).toEqual(['otp:ip:1.2.3.0/24', `privacy:erase:${admin.user.id}`]);
    expect(
      (await all<{ id: string }>('SELECT id FROM dev_outbox ORDER BY id')).map((r) => r.id),
    ).toEqual(['M2']);
    const notes = await all<{ id: string; payload: string }>(
      'SELECT id, payload FROM notifications ORDER BY id',
    );
    expect(notes.map((n) => n.id)).toEqual(['N2', 'N3']);
    expect(JSON.parse(notes[0]!.payload).email).toBe(OTHER);
  }, 20_000);

  /** The real upload route builds the key. A failed abort then leaves one pending row. */
  async function rememberAbort(owner: { cookie: string; user: { id: string; email: string } }) {
    const filename = `${owner.user.email}.mp4`;
    const spy = vi.spyOn(deps.storage, 'abortMultipart').mockRejectedValue(new Error('network'));
    try {
      const created = await call(app, 'POST', '/api/admin/uploads', {
        cookie: owner.cookie,
        json: { kind: 'final', filename, size: 11, contentType: 'video/mp4' },
      });
      expect(created.status).toBe(201);
      const { uploadId } = (await created.json()) as { uploadId: string };
      expect(
        (await call(app, 'DELETE', `/api/admin/uploads/${uploadId}`, { cookie: owner.cookie }))
          .status,
      ).toBe(204);
    } finally {
      spy.mockRestore();
    }
    const row = await env.DB.prepare('SELECT key, owner_id AS ownerId FROM upload_aborts').first<{
      key: string;
      ownerId: string;
    }>();
    return { filename, row };
  }

  const eraseOwner = (email: string) =>
    privacy.erase(
      db,
      email,
      {
        actorType: 'user',
        actorId: admin.user.id,
        action: 'privacy.erase',
        targetType: 'privacy',
        targetId: 'erase',
        metadata: { emailSha256: 'test' },
        at: NOW,
      },
      {
        tenantId: UPLOAD_TENANT_ID,
        actorId: admin.user.id,
        pepper: deps.config.secrets.otpPepper,
      },
    );

  it('removes a pending abort whose key safeFilename built from that address when that person is erased', async () => {
    const { filename, row } = await rememberAbort(admin);
    const stored = safeFilename(filename);
    expect(row?.key.endsWith(`/${stored}`)).toBe(true);
    expect(row?.key).not.toContain('@');
    expect(row?.key).not.toContain(admin.user.email);
    expect(versionSourceKey('v', 'ver', filename).endsWith(`/${stored}`)).toBe(true);
    expect(row?.ownerId).toBe(admin.user.id);
    await eraseOwner(admin.user.email);
    expect(await all('SELECT id FROM upload_aborts')).toEqual([]);
  });

  it('removes that abort through the portal when the filename carries the viewer address', async () => {
    const buyer = 'buyer@client.test';
    await run(
      `INSERT INTO viewers (id, share_id, email, domain, origin, first_verified_at, last_seen_at)
       VALUES ('VW-BUYER', 'S1', ?, 'client.test', 'invited', 1, 1)`,
      buyer,
    );
    const filename = `${buyer}.mp4`;
    const spy = vi.spyOn(deps.storage, 'abortMultipart').mockRejectedValue(new Error('network'));
    try {
      const created = await call(app, 'POST', '/api/admin/uploads', {
        cookie: admin.cookie,
        json: { kind: 'final', filename, size: 11, contentType: 'video/mp4' },
      });
      expect(created.status).toBe(201);
      const { uploadId } = (await created.json()) as { uploadId: string };
      expect(
        (await call(app, 'DELETE', `/api/admin/uploads/${uploadId}`, { cookie: admin.cookie }))
          .status,
      ).toBe(204);
    } finally {
      spy.mockReset();
      spy.mockResolvedValue(undefined);
    }
    const row = await env.DB.prepare(
      'SELECT key, r2_upload_id AS r2UploadId, owner_id AS ownerId FROM upload_aborts',
    ).first<{ key: string; r2UploadId: string; ownerId: string }>();
    expect(row?.key.endsWith(`/${safeFilename(filename)}`)).toBe(true);
    expect(row?.key).not.toContain('@');
    expect(row?.ownerId).toBe(admin.user.id);

    const res = await erase({ email: buyer, confirm: buyer });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ erased: true, viewers: 1 });
    expect(await all('SELECT id FROM upload_aborts')).toEqual([]);
    expect(spy).toHaveBeenCalledWith(row?.key, row?.r2UploadId);
    spy.mockRestore();
  });

  it('still drops that abort when aborting the multipart throws, and does not write it back', async () => {
    const buyer = 'buyer@client.test';
    await run(
      `INSERT INTO viewers (id, share_id, email, domain, origin, first_verified_at, last_seen_at)
       VALUES ('VW-BUYER', 'S1', ?, 'client.test', 'invited', 1, 1)`,
      buyer,
    );
    const filename = `notes ${buyer}.mp4`;
    const spy = vi.spyOn(deps.storage, 'abortMultipart').mockRejectedValue(new Error('network'));
    try {
      const created = await call(app, 'POST', '/api/admin/uploads', {
        cookie: admin.cookie,
        json: { kind: 'final', filename, size: 11, contentType: 'video/mp4' },
      });
      expect(created.status).toBe(201);
      const { uploadId } = (await created.json()) as { uploadId: string };
      expect(
        (await call(app, 'DELETE', `/api/admin/uploads/${uploadId}`, { cookie: admin.cookie }))
          .status,
      ).toBe(204);
    } finally {
      spy.mockClear();
    }
    const before = await all('SELECT id FROM upload_aborts');
    expect(before).toHaveLength(1);
    const res = await erase({ email: buyer, confirm: buyer });
    expect(res.status).toBe(200);
    expect(await all('SELECT id FROM upload_aborts')).toEqual([]);
    spy.mockRestore();
  });

  it('leaves the viewer-named abort when a different viewer is erased through the portal', async () => {
    const { row } = await rememberAbort(admin);
    const res = await erase({ email: OTHER, confirm: OTHER });
    expect(res.status).toBe(200);
    expect(
      (await all<{ ownerId: string }>('SELECT owner_id AS ownerId FROM upload_aborts')).map(
        (item) => item.ownerId,
      ),
    ).toEqual([row?.ownerId]);
  });

  it('leaves a pending abort when a different person is erased', async () => {
    const { row } = await rememberAbort(admin);
    expect(row?.ownerId).toBe(admin.user.id);
    await eraseOwner(member.user.email);
    expect(
      (await all<{ ownerId: string }>('SELECT owner_id AS ownerId FROM upload_aborts')).map(
        (item) => item.ownerId,
      ),
    ).toEqual([admin.user.id]);
  });

  it('audits privacy.erase with a hash of the address only', async () => {
    await erase({ email: VICTIM, confirm: VICTIM });
    const rows = await all<{ metadata: string }>(
      `SELECT metadata FROM audit_log WHERE action = 'privacy.erase'`,
    );
    expect(rows).toHaveLength(1);
    expect(JSON.parse(rows[0]!.metadata)).toEqual({ emailSha256: await jobKey(VICTIM) });
  });

  it('is idempotent', async () => {
    await erase({ email: VICTIM, confirm: VICTIM });
    const second = await erase({ email: VICTIM.toUpperCase(), confirm: VICTIM });
    expect(second.status).toBe(200);
    expect(await second.json()).toEqual({ erased: true, viewers: 0 });
    expect(await tablesMentioning(VICTIM)).toEqual([]);
  }, 20_000);

  it('can erase two people who viewed the same screening', async () => {
    expect((await erase({ email: VICTIM, confirm: VICTIM })).status).toBe(200);
    expect((await erase({ email: OTHER, confirm: OTHER })).status).toBe(200);
    const emails = (
      await all<{ email: string }>('SELECT email FROM viewers WHERE share_id = ?', 'S1')
    ).map((r) => r.email);
    expect(emails.every((e) => e.startsWith('erased'))).toBe(true);
    expect(new Set(emails).size).toBe(emails.length);
    expect(await tablesMentioning(OTHER)).toEqual([]);
  }, 20_000);

  it('refuses a staff address with 409 and changes nothing', async () => {
    const res = await erase({ email: member.user.email, confirm: member.user.email });
    expect(res.status).toBe(409);
    expect(((await res.json()) as { error: { message: string } }).error.message).toBe(
      'Staff accounts are managed in Users',
    );
    expect(await count('users')).toBe(2);
    expect(await all(`SELECT id FROM audit_log WHERE action = 'privacy.erase'`)).toEqual([]);
  });

  it('needs confirm to repeat the address', async () => {
    expect((await erase({ email: VICTIM, confirm: OTHER })).status).toBe(400);
    expect((await erase({ email: VICTIM })).status).toBe(400);
    expect(await tablesMentioning(VICTIM)).not.toEqual([]);
  }, 20_000);

  it('is admin-only', async () => {
    expect((await erase({ email: VICTIM, confirm: VICTIM }, member.cookie)).status).toBe(403);
    expect(
      (
        await call(app, 'POST', '/api/admin/privacy/erase', {
          json: { email: VICTIM, confirm: VICTIM },
        })
      ).status,
    ).toBe(401);
    expect(await tablesMentioning(VICTIM)).not.toEqual([]);
  }, 20_000);
});

describe('look-alike addresses are other people', () => {
  beforeEach(seed);
  const ANN = 'ann@x.com';
  const ALIKES = ['joann@x.com', 'ann@x.com.au', 'xann@x.com'];
  const WILD = 'a_b+c@x.com';
  const WILD_LIKE = ['aXb+c@x.com', 'a_b+cd@x.com', 'a_bXc@x.com'];

  async function seedLookAlikes(people: string[]) {
    for (const [i, e] of people.entries()) {
      await run(
        'INSERT INTO rate_limits (key, window_start, count) VALUES (?, ?, 1)',
        `otp:email:${e}`,
        NOW,
      );
      await run(
        'INSERT INTO rate_limits (key, window_start, count) VALUES (?, ?, 1)',
        `otp:viewer:S1:${e}`,
        NOW,
      );
      await run(
        `INSERT INTO dev_outbox (id, to_email, subject, html, text, created_at) VALUES (?, ?, 's', ?, ?, ?)`,
        `DO${i}`,
        e,
        `<p>${e}</p>`,
        `hello ${e}`,
        NOW,
      );
      await run(
        `INSERT INTO notifications (id, user_id, kind, payload, created_at) VALUES (?, ?, 'share_forwarded', ?, 1)`,
        `NN${i}`,
        admin.user.id,
        JSON.stringify({ email: e, domain: e.split('@')[1] }),
      );
      await run(
        `INSERT INTO audit_log (id, actor_type, action, metadata, created_at) VALUES (?, 'user', 'share.create', ?, ?)`,
        `AA${i}`,
        JSON.stringify({ note: `to ${e}` }),
        NOW,
      );
    }
  }
  const snapshot = async () => ({
    rate: await all('SELECT key FROM rate_limits ORDER BY key'),
    outbox: await all('SELECT id, to_email FROM dev_outbox ORDER BY id'),
    notes: await all(`SELECT id, payload FROM notifications WHERE id LIKE 'NN%' ORDER BY id`),
    audit: await all(`SELECT id, metadata FROM audit_log WHERE id LIKE 'AA%' ORDER BY id`),
  });

  it.each([
    [ANN, ALIKES],
    [WILD, WILD_LIKE],
  ])('erasing %s leaves the look-alikes untouched', async (target, others) => {
    await seedLookAlikes([target, ...others]);
    const before = await snapshot();
    const res = await call(app, 'POST', '/api/admin/privacy/erase', {
      cookie: admin.cookie,
      json: { email: target, confirm: target },
    });
    expect(res.status).toBe(200);
    const after = await snapshot();
    const keep = <T extends Record<string, unknown>>(rows: T[], idKey: string) =>
      rows.filter(
        (r) =>
          !String(r[idKey]).endsWith(`:${target}`) &&
          r[idKey] !== 'DO0' &&
          r[idKey] !== 'NN0' &&
          r[idKey] !== 'AA0',
      );
    // Everything except the target's own rows is byte-for-byte unchanged. The erase itself
    // counts on the admin's hourly budget; that key names the admin, not the address.
    expect(after.rate).toEqual(
      [
        ...before.rate.filter((r) => !String(r['key']).endsWith(`:${target}`)),
        { key: `privacy:erase:${admin.user.id}` },
      ].sort((a, b) => {
        const ak = String(a['key']);
        const bk = String(b['key']);
        return ak < bk ? -1 : ak > bk ? 1 : 0;
      }),
    );
    expect(after.outbox).toEqual(before.outbox.filter((r) => r['id'] !== 'DO0'));
    expect(after.notes.filter((r) => r['id'] !== 'NN0')).toEqual(keep(before.notes, 'id'));
    expect(after.audit.filter((r) => r['id'] !== 'AA0')).toEqual(keep(before.audit, 'id'));
    // The target's own rows are gone or redacted (a substring grep would also hit the look-alikes).
    expect(after.notes.find((r) => r['id'] === 'NN0')).toBeUndefined();
    expect(after.audit.find((r) => r['id'] === 'AA0')?.['metadata']).toBe('{"note":"to erased"}');
  });

  it('exports only the exact address', async () => {
    await seedLookAlikes([ANN, ...ALIKES]);
    const body = (await (
      await call(app, 'POST', '/api/admin/privacy/export', {
        cookie: admin.cookie,
        json: { email: ANN },
      })
    ).json()) as Export;
    expect(body.rateLimitKeys).toBe(2);
    expect((body.notifications as { id: string }[]).map((n) => n.id)).toEqual(['NN0']);
    expect((body.auditMentions as { id: string }[]).map((n) => n.id)).toEqual(['AA0']);
  });
});

describe('forms an address can take in stored text', () => {
  beforeEach(seed);
  const ANN = 'ann@x.com';
  const audit = (id: string, metadata: string) =>
    run(
      `INSERT INTO audit_log (id, actor_type, action, metadata, created_at) VALUES (?, 'user', 'share.create', ?, ?)`,
      id,
      metadata,
      NOW,
    );
  const rows = () =>
    all<{ id: string; metadata: string }>(
      `SELECT id, metadata FROM audit_log WHERE id LIKE 'F%' ORDER BY id`,
    );

  async function seedForms() {
    await audit('F1', JSON.stringify({ note: `Hi\n${ANN}` })); // literal backslash-n before the address in the stored text
    await audit('F2', JSON.stringify({ note: `see ${ANN}.` })); // sentence-final dot
    await audit('F3', JSON.stringify({ note: `(${ANN}), thanks` }));
    await audit('F4', JSON.stringify({ note: 'x.ann@x.com' })); // someone else
    await audit('F5', JSON.stringify({ [ANN]: 1 })); // only in a key
    await audit('F6', `plain text for ${ANN} (not JSON)`);
    await audit('F7', JSON.stringify({ note: 'ann@x.com.au' })); // someone else
  }

  it('exports and erases every real mention and nothing else', async () => {
    await seedForms();
    const body = (await (
      await call(app, 'POST', '/api/admin/privacy/export', {
        cookie: admin.cookie,
        json: { email: ANN },
      })
    ).json()) as Export;
    expect((body.auditMentions as { id: string }[]).map((a) => a.id)).toEqual([
      'F1',
      'F2',
      'F3',
      'F5',
      'F6',
    ]);

    const before = await rows();
    const res = await call(app, 'POST', '/api/admin/privacy/erase', {
      cookie: admin.cookie,
      json: { email: ANN, confirm: ANN },
    });
    expect(res.status).toBe(200);
    const after = Object.fromEntries((await rows()).map((r) => [r.id, r.metadata]));
    expect(after['F1']).toBe(JSON.stringify({ note: 'Hi\nerased' }));
    expect(after['F2']).toBe(JSON.stringify({ note: 'see erased.' }));
    expect(after['F3']).toBe(JSON.stringify({ note: '(erased), thanks' }));
    expect(after['F5']).toBe(JSON.stringify({ erased: 1 }));
    expect(after['F6']).toBe('plain text for erased (not JSON)');
    for (const id of ['F4', 'F7'])
      expect(after[id]).toBe(before.find((r) => r.id === id)!.metadata);
  });

  it('erases 500 notifications that name the address, and only those', async () => {
    const insert = env.DB.prepare(
      `INSERT INTO notifications (id, user_id, kind, payload, created_at) VALUES (?, ?, 'share_forwarded', ?, 1)`,
    );
    const stmts = Array.from({ length: 500 }, (_, i) =>
      insert.bind(
        `BULK${String(i).padStart(4, '0')}`,
        admin.user.id,
        JSON.stringify({ email: ANN, i }),
      ),
    );
    for (let i = 0; i < stmts.length; i += 100) await env.DB.batch(stmts.slice(i, i + 100));
    await run(
      `INSERT INTO notifications (id, user_id, kind, payload, created_at) VALUES ('KEEP', ?, 'k', ?, 1)`,
      admin.user.id,
      JSON.stringify({ email: 'joann@x.com' }),
    );
    const res = await call(app, 'POST', '/api/admin/privacy/erase', {
      cookie: admin.cookie,
      json: { email: ANN, confirm: ANN },
    });
    expect(res.status).toBe(200);
    expect(await all<{ id: string }>(`SELECT id FROM notifications WHERE id LIKE 'BULK%'`)).toEqual(
      [],
    );
    expect(
      await all<{ id: string }>(`SELECT id FROM notifications WHERE id = 'KEEP'`),
    ).toHaveLength(1);
  });

  it('erases 2,000 notifications in the same batch as the viewer update', async () => {
    const insert = env.DB.prepare(
      `INSERT INTO notifications (id, user_id, kind, payload, created_at) VALUES (?, ?, 'share_forwarded', ?, 1)`,
    );
    const stmts = Array.from({ length: 2000 }, (_, i) =>
      insert.bind(
        `BULK${String(i).padStart(4, '0')}`,
        admin.user.id,
        JSON.stringify({ email: ANN, i }),
      ),
    );
    for (let i = 0; i < stmts.length; i += 100) await env.DB.batch(stmts.slice(i, i + 100));
    const batch = vi.spyOn(deps.db, 'batch');
    const res = await call(app, 'POST', '/api/admin/privacy/erase', {
      cookie: admin.cookie,
      json: { email: ANN, confirm: ANN },
    });
    expect(res.status).toBe(200);
    expect(await count('notifications')).toBe(4); // the seeded rows name other people
    const sizes = batch.mock.calls.map(([items]) => items.length);
    // One personal-data batch holds the viewer update and every notification delete.
    // A later small batch only marks the job complete, after that commit.
    expect(sizes.filter((n) => n > 15)).toHaveLength(1);
    expect(Math.max(...sizes)).toBeGreaterThan(15);
    batch.mockRestore();
  });
});

const BUYER = 'buyer@example.test';
const SECRET_BODY = 'synthetic question about a delay';
const SECRET_ANSWER = 'synthetic answer for the buyer';
const SECRET_BRIEF = 'synthetic brief the buyer can share internally';

describe('buyer content purge and erasure', () => {
  beforeEach(seed);
  const audit = {
    actorType: 'user' as const,
    actorId: 'staff',
    action: 'privacy.erase',
    at: NOW,
    metadata: { viewers: 1 },
  };

  async function seedBuyerContent() {
    await run(
      `INSERT INTO viewers (id, share_id, email, domain, origin, first_verified_at, last_seen_at)
       VALUES ('VW-B', 'S1', ?, 'example.test', 'invited', 10, 20)`,
      BUYER,
    );
    const old = NOW - 90 * DAY - 1000;
    const young = NOW - DAY;
    await run(
      `INSERT INTO share_questions (id, share_id, viewer_id, body, status, answer, created_at)
       VALUES ('Q-OLD', 'S1', 'VW-B', ?, 'resolved', ?, ?), ('Q-NEW', 'S1', 'VW-B', ?, 'open', NULL, ?)`,
      SECRET_BODY,
      SECRET_ANSWER,
      old,
      SECRET_BODY,
      young,
    );
    await run(
      `INSERT INTO assumption_entries (id, share_id, viewer_id, assumption_id, value, unit, first_stored_at)
       VALUES ('A-OLD', 'S1', 'VW-B', 'days', 14, 'days', ?), ('A-NEW', 'S1', 'VW-B', 'hours', 3, 'hours', ?)`,
      old,
      young,
    );
    await run(
      `INSERT INTO calculator_opens (share_id, viewer_id, first_stored_at) VALUES ('S1', 'VW-B', ?)`,
      old,
    );
    await run(
      `INSERT INTO champion_briefs (id, share_id, viewer_id, status, body, first_stored_at)
       VALUES ('B-OLD', 'S1', 'VW-B', 'draft', ?, ?)`,
      SECRET_BRIEF,
      old,
    );
    for (const [kind, key, at] of [
      ['question', 'VW-B:Q-OLD', old],
      ['question', 'VW-B:Q-NEW', young],
      ['entry', 'S1:VW-B:days', old],
      ['entry', 'S1:VW-B:hours', young],
      ['open', 'S1:VW-B', old],
      ['brief', 'S1:VW-B', old],
    ] as const) {
      await run(
        `INSERT INTO buyer_content_clock (kind, key, first_stored_at) VALUES (?, ?, ?)`,
        kind,
        key,
        at,
      );
    }
  }

  it('deletes due buyer content and leaves a younger row, without echoing it', async () => {
    await seedBuyerContent();
    const ftsBefore = await count('search_fts');
    const logs: [string, unknown][] = [];
    await runRetention({ store: createRetentionStore(db), log: (e, d) => logs.push([e, d]) }, NOW);

    expect(await all(`SELECT id FROM share_questions`)).toEqual([{ id: 'Q-NEW' }]);
    expect(
      await all(
        `SELECT id FROM share_questions INDEXED BY idx_share_questions_share_id_created_at WHERE share_id = 'S1'`,
      ),
    ).toEqual([{ id: 'Q-NEW' }]);
    expect(
      await all(
        `SELECT id FROM share_questions INDEXED BY idx_share_questions_viewer_id WHERE viewer_id = 'VW-B'`,
      ),
    ).toEqual([{ id: 'Q-NEW' }]);
    expect(await all(`SELECT id FROM assumption_entries`)).toEqual([{ id: 'A-NEW' }]);
    expect(await count('calculator_opens')).toBe(0);
    expect(await all(`SELECT id FROM champion_briefs`)).toEqual([]);
    expect(await all(`SELECT key FROM buyer_content_clock ORDER BY key`)).toEqual([
      { key: 'S1:VW-B:hours' },
      { key: 'VW-B:Q-NEW' },
    ]);
    expect(await count('search_fts')).toBe(ftsBefore);
    const ftsSql = await all<{ sql: string }>(
      `SELECT sql AS sql FROM sqlite_master WHERE name = 'search_fts'`,
    );
    expect(ftsSql[0]?.sql ?? '').not.toContain('assumption_entries');
    expect(ftsSql[0]?.sql ?? '').not.toContain('champion_briefs');
    const text = JSON.stringify(logs);
    expect(text).not.toContain(SECRET_BODY);
    expect(text).not.toContain(SECRET_ANSWER);
    expect(text).not.toContain(SECRET_BRIEF);
    expect(text).not.toContain('"value":14');
  });

  it('erases buyer content before day 90, and a later purge does not recreate it', async () => {
    await seedBuyerContent();
    await run(`UPDATE assumption_entries SET first_stored_at = ?`, NOW - DAY);
    await run(`UPDATE champion_briefs SET first_stored_at = ?`, NOW - DAY);
    await run(`UPDATE calculator_opens SET first_stored_at = ?`, NOW - DAY);
    await run(`UPDATE share_questions SET created_at = ?`, NOW - DAY);
    await run(`UPDATE buyer_content_clock SET first_stored_at = ?`, NOW - DAY);
    await privacy.erase(db, BUYER, audit, {
      tenantId: UPLOAD_TENANT_ID,
      actorId: 'staff',
      pepper: deps.config.secrets.otpPepper,
    });
    expect(await count('assumption_entries')).toBe(0);
    expect(await count('calculator_opens')).toBe(0);
    expect(await count('champion_briefs')).toBe(0);
    expect(await count('share_questions')).toBe(0);
    expect(await count('buyer_content_clock')).toBe(0);
    await runRetention({ store: createRetentionStore(db) }, NOW);
    expect(await count('assumption_entries')).toBe(0);
    expect(await count('champion_briefs')).toBe(0);
  });

  it('keeps a save in flight from recreating purged or erased content', async () => {
    await seedBuyerContent();
    const batches: number[] = [];
    const orig = env.DB.batch.bind(env.DB);
    const spy = vi.spyOn(env.DB, 'batch').mockImplementation(async (stmts) => {
      batches.push(stmts.length);
      return orig(stmts);
    });
    await runRetention({ store: createRetentionStore(db) }, NOW);
    spy.mockRestore();
    expect(batches.some((n) => n >= 2)).toBe(true);

    const saved = await problemRoom.saveAssumption(db, {
      shareId: 'S1',
      viewerId: 'VW-B',
      assumptionId: 'days',
      value: 15,
      unit: 'days',
      min: 0,
      max: 90,
      at: NOW,
    });
    expect(saved.firstStoredAt).toBe(NOW);

    await privacy.erase(db, BUYER, audit, {
      tenantId: UPLOAD_TENANT_ID,
      actorId: 'staff',
      pepper: deps.config.secrets.otpPepper,
    });
    await expect(
      problemRoom.saveAssumption(db, {
        shareId: 'S1',
        viewerId: 'VW-B',
        assumptionId: 'days',
        value: 16,
        unit: 'days',
        min: 0,
        max: 90,
        at: NOW + 5,
      }),
    ).rejects.toThrow();
    expect(await count('assumption_entries')).toBe(0);
    expect(await all(`SELECT key FROM buyer_content_clock WHERE key LIKE '%VW-B%'`)).toEqual([]);
  });

  async function retentionAudits() {
    return all<{
      action: string;
      actor_type: string;
      actor_id: string | null;
      target_id: string | null;
      ip_prefix: string | null;
      metadata: string;
    }>(
      `SELECT action, actor_type, actor_id, target_id, ip_prefix, metadata
       FROM audit_log WHERE action = 'retention.run'`,
    );
  }

  it('records one audit row of counts after a successful run, not one per buyer', async () => {
    await seedBuyerContent();
    const old = NOW - 90 * DAY - 1000;
    await run(
      `INSERT INTO viewers (id, share_id, email, domain, origin, first_verified_at, last_seen_at)
       VALUES ('VW-C', 'S1', 'other@example.test', 'example.test', 'forward', 10, 20)`,
    );
    await run(
      `INSERT INTO share_questions (id, share_id, viewer_id, body, status, answer, created_at)
       VALUES ('Q-OLD-C', 'S1', 'VW-C', ?, 'open', NULL, ?)`,
      SECRET_BODY,
      old,
    );
    await run(
      `INSERT INTO buyer_content_clock (kind, key, first_stored_at) VALUES ('question', 'VW-C:Q-OLD-C', ?)`,
      old,
    );
    await runRetention({ store: createRetentionStore(db), clock: { now: () => NOW + 2500 } }, NOW);
    const rows = await retentionAudits();
    expect(rows).toHaveLength(1);
    const row = rows[0]!;
    expect(row.actor_type).toBe('system');
    expect(row.actor_id).toBeNull();
    expect(row.target_id).toBeNull();
    expect(row.ip_prefix).toBeNull();
    const metadata = JSON.parse(row.metadata) as {
      startedAt: number;
      endedAt: number;
      outcome: string;
      counts: Record<string, number>;
    };
    expect(Object.keys(metadata).sort()).toEqual(['counts', 'endedAt', 'outcome', 'startedAt']);
    expect(metadata.startedAt).toBe(NOW);
    expect(metadata.endedAt).toBe(NOW + 2500);
    expect(metadata.outcome).toBe('ok');
    expect(metadata.counts).toMatchObject({
      questions: 2,
      entries: 1,
      opens: 1,
      briefs: 1,
      clocks: 5,
    });
    const text = JSON.stringify(row);
    expect(text).not.toContain(BUYER);
    expect(text).not.toContain('other@example.test');
    expect(text).not.toContain('VW-B');
    expect(text).not.toContain('VW-C');
    expect(text).not.toContain(SECRET_BODY);
    expect(text).not.toContain(SECRET_ANSWER);
    expect(text).not.toContain(SECRET_BRIEF);
  });

  it('records an error class when a delete fails, and does not store the message', async () => {
    await seedBuyerContent();
    await run(
      `INSERT INTO sessions (id_hash, user_id, created_at, last_seen_at, expires_at)
       VALUES ('expired-session', ?, 1, 1, 1)`,
      admin.user.id,
    );
    await run(
      `CREATE TRIGGER fail_sessions BEFORE DELETE ON sessions
       BEGIN SELECT RAISE(ABORT, 'buyer@example.test VW-B secret-body'); END`,
    );
    try {
      await expect(
        runRetention({ store: createRetentionStore(db), clock: { now: () => NOW + 1000 } }, NOW),
      ).rejects.toThrow(/retention failed/);
      const rows = await retentionAudits();
      expect(rows).toHaveLength(1);
      const metadata = JSON.parse(rows[0]!.metadata) as { outcome: string };
      expect(metadata.outcome).toMatch(/^[A-Za-z_$][A-Za-z0-9_$]*$/);
      expect(metadata.outcome).not.toBe('ok');
      const text = JSON.stringify(rows[0]);
      expect(text).not.toContain('buyer@example.test');
      expect(text).not.toContain('VW-B');
      expect(text).not.toContain('secret-body');
      expect(text).not.toContain(SECRET_BODY);
    } finally {
      await run('DROP TRIGGER IF EXISTS fail_sessions');
    }
  });
});
