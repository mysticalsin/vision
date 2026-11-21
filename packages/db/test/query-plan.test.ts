import { env } from 'cloudflare:test';
import { beforeEach, describe, expect, it } from 'vitest';
import { adminVideos, createDb, users, type Db } from '../src/index.js';
import type { D1PreparedStatement } from '@cloudflare/workers-types';

/**
 * Plans and counts for the admin video list, the review queue, anonymised-mention
 * lookups, live shares, viewer forwards, notification filters and exception audit.
 * Synthetic rows only. S7-5 (knowledge list) is deferred: knowledge.ts is owned elsewhere.
 */

const AT = 1_700_000_000_000;
const CUSTOMER_ID = 'cust-synthetic-globex';
const MENTION_VIDEOS = 200;
const QUEUE_VIDEOS = 40;
const QUEUE_LIMIT = 25;

interface Counted {
  database: D1Database;
  queries: string[];
}

function countingDatabase(inner: D1Database): Counted {
  const queries: string[] = [];
  const database = {
    prepare(sql: string) {
      queries.push(sql);
      return inner.prepare(sql);
    },
    batch: (statements: D1PreparedStatement[]) => inner.batch(statements),
    exec: (sql: string) => inner.exec(sql),
  } as D1Database;
  return { database, queries };
}

async function explain(sql: string, params: readonly unknown[] = []): Promise<string> {
  const { results } = await env.DB.prepare(`EXPLAIN QUERY PLAN ${sql}`)
    .bind(...params)
    .all<{ detail: string }>();
  return results.map((row) => row.detail).join('\n');
}

function expectIndex(detail: string, index: string) {
  expect(detail, detail).toMatch(new RegExp(`USING (?:COVERING )?INDEX ${index}\\b`));
}

async function batch(statements: D1PreparedStatement[]) {
  const size = 80;
  for (let i = 0; i < statements.length; i += size) {
    await env.DB.batch(statements.slice(i, i + size));
  }
}

beforeEach(async () => {
  await env.DB.batch([
    env.DB.prepare('UPDATE videos SET current_version_id = NULL, published_version_id = NULL'),
    ...[
      'notifications',
      'audit_log',
      'share_items',
      'shares',
      'viewers',
      'viewer_consents',
      'search_chunks',
      'detections',
      'video_versions',
      'videos',
      'scope_reviews',
      'scope_decisions',
      'access_scopes',
      'user_roles',
      'sessions',
      'users',
    ].map((table) => env.DB.prepare(`DELETE FROM ${table}`)),
  ]);
});

describe('query plans use an index', () => {
  it('sorts the admin list on the partial created_at index', async () => {
    const detail = await explain(
      `SELECT videos.id,
              (SELECT count(*) FROM detections
                WHERE detections.version_id = videos.current_version_id AND detections.status = 'pending')
         FROM videos
         LEFT JOIN video_versions ON video_versions.id = videos.current_version_id
        WHERE videos.status <> 'deleted'
        ORDER BY videos.created_at DESC, videos.id DESC
        LIMIT ?`,
      [26],
    );
    expectIndex(detail, 'idx_videos_list_created');
  });

  it('reads the review queue through video_versions(status, created_at)', async () => {
    const detail = await explain(
      `SELECT video_versions.id
         FROM videos
         INNER JOIN video_versions ON video_versions.id = videos.current_version_id
        WHERE videos.status <> 'deleted' AND video_versions.status = ?
        ORDER BY video_versions.created_at ASC, video_versions.id ASC
        LIMIT ?`,
      ['needs_review', 26],
    );
    expectIndex(detail, 'idx_video_versions_status_created');
  });

  it('counts live shares, recent forwards, notification filters and exception audit by index', async () => {
    const now = AT;
    const live = await explain(
      `SELECT count(*) FROM shares
        WHERE revoked_at IS NULL AND (expires_at IS NULL OR expires_at > ?)`,
      [now],
    );
    expectIndex(live, 'idx_shares_live');

    const forwards = await explain(
      `SELECT w.id FROM viewers w
        WHERE w.origin = 'forward' AND w.first_verified_at BETWEEN ? AND ?
        ORDER BY w.first_verified_at DESC, w.id DESC
        LIMIT 10`,
      [now - 86_400_000, now],
    );
    expectIndex(forwards, 'idx_viewers_origin_verified');

    const names = await explain(
      `SELECT json_extract(payload, '$.videoId') FROM notifications
        WHERE kind = 'video_names_customer' AND json_extract(payload, '$.customerId') = ?`,
      [CUSTOMER_ID],
    );
    expectIndex(names, 'idx_notifications_names_customer');

    const flagged = await explain(
      `SELECT id FROM notifications
        WHERE user_id = ? AND kind = 'share_flagged'
          AND json_extract(payload, '$.shareId') = ? AND json_extract(payload, '$.videoId') = ?`,
      ['synthetic-admin', 'synthetic-share', 'synthetic-video'],
    );
    expectIndex(flagged, 'idx_notifications_share_flagged');

    const audit = await explain(
      `SELECT id FROM audit_log
        WHERE action = 'access.exception_expire' AND target_id = ? LIMIT 1`,
      ['synthetic-review'],
    );
    expectIndex(audit, 'idx_audit_action_target');

    const expired = await explain(
      `SELECT id FROM scope_reviews
        WHERE status = 'resolved' AND exception_expires_at IS NOT NULL AND exception_expires_at <= ?`,
      [now],
    );
    expectIndex(expired, 'idx_scope_reviews_status_expires');
  });
});

describe('anonymised mention lookups stay one query', () => {
  it(`flags ${MENTION_VIDEOS} synthetic videos without a per-video read`, async () => {
    const counted = countingDatabase(env.DB);
    const db = createDb(counted.database);
    const admin = await users.create(db, {
      email: 'synthetic-admin@example.test',
      role: 'admin',
      createdAt: AT,
    });

    const videos: D1PreparedStatement[] = [];
    const versions: D1PreparedStatement[] = [];
    const links: D1PreparedStatement[] = [];
    const chunks: D1PreparedStatement[] = [];
    const notes: D1PreparedStatement[] = [];
    for (let i = 0; i < MENTION_VIDEOS; i += 1) {
      const videoId = `synthetic-video-${i}`;
      const versionId = `synthetic-version-${i}`;
      videos.push(
        env.DB.prepare(
          `INSERT INTO videos (id, title, status, section, created_at, updated_at, published_at, synthetic)
           VALUES (?, ?, 'published', 'anonymised', ?, ?, ?, 1)`,
        ).bind(videoId, `Synthetic video ${i}`, AT + i, AT + i, AT + i),
      );
      versions.push(
        env.DB.prepare(
          `INSERT INTO video_versions (id, video_id, number, status, created_at, created_by)
           VALUES (?, ?, 1, 'ready', ?, ?)`,
        ).bind(versionId, videoId, AT + i, admin.id),
      );
      links.push(
        env.DB.prepare(
          `UPDATE videos SET current_version_id = ?, published_version_id = ? WHERE id = ?`,
        ).bind(versionId, versionId, videoId),
      );
      chunks.push(
        env.DB.prepare(
          `INSERT INTO search_chunks (id, video_id, version_id, kind, start_ms, text)
           VALUES (?, ?, ?, 'transcript', 0, ?)`,
        ).bind(
          `synthetic-chunk-${i}`,
          videoId,
          versionId,
          'Synthetic transcript: the Globex dashboard loads',
        ),
      );
      notes.push(
        env.DB.prepare(
          `INSERT INTO notifications (id, user_id, kind, payload, created_at) VALUES (?, ?, 'video_names_customer', ?, ?)`,
        ).bind(
          `synthetic-note-${i}`,
          admin.id,
          JSON.stringify({ videoId, customerId: CUSTOMER_ID }),
          AT,
        ),
      );
    }
    await batch(videos);
    await batch(versions);
    await batch(links);
    await batch(chunks);
    await batch(notes);

    counted.queries.length = 0;
    const started = performance.now();
    const flagged = await adminVideos.flagAnonymisedMentions(
      db,
      { id: CUSTOMER_ID, name: 'Globex', aliases: [] },
      AT,
      (videoId) => ({
        actorType: 'system',
        action: 'video.customer_flag',
        targetType: 'video',
        targetId: videoId,
        at: AT,
      }),
    );
    const ms = performance.now() - started;
    expect(flagged).toEqual([]);

    const selects = counted.queries.filter((sql) => /^\s*select\b/i.test(sql));
    const chunkReads = selects.filter((sql) => /\bsearch_chunks\b/i.test(sql));
    const flagReads = selects.filter(
      (sql) => /\bnotifications\b/i.test(sql) && /json_extract/i.test(sql),
    );
    const lookups = chunkReads.length + flagReads.length;
    expect(
      {
        chunkReads: chunkReads.length,
        flagReads: flagReads.length,
        lookups,
        flagged: flagged.length,
        ms: Math.round(ms),
      },
      `${MENTION_VIDEOS} videos took ${ms.toFixed(1)}ms`,
    ).toEqual({
      chunkReads: 1,
      flagReads: 1,
      lookups: 2,
      flagged: 0,
      ms: expect.any(Number),
    });
  });
});

describe('review queue page size', () => {
  it('returns at most the requested page and a cursor for the rest', async () => {
    const db: Db = createDb(env.DB);
    const admin = await users.create(db, {
      email: 'synthetic-queue@example.test',
      role: 'admin',
      createdAt: AT,
    });
    const statements: D1PreparedStatement[] = [];
    for (let i = 0; i < QUEUE_VIDEOS; i += 1) {
      const n = String(i).padStart(3, '0');
      const videoId = `synthetic-queue-video-${n}`;
      const versionId = `synthetic-queue-version-${n}`;
      statements.push(
        env.DB.prepare(
          `INSERT INTO videos (id, title, status, created_at, updated_at, synthetic)
           VALUES (?, ?, 'needs_review', ?, ?, 1)`,
        ).bind(videoId, `Synthetic queue ${n}`, AT + i, AT + i),
        env.DB.prepare(
          `INSERT INTO video_versions (id, video_id, number, status, created_at, created_by)
           VALUES (?, ?, 1, 'needs_review', ?, ?)`,
        ).bind(versionId, videoId, AT + i, admin.id),
        env.DB.prepare(`UPDATE videos SET current_version_id = ? WHERE id = ?`).bind(
          versionId,
          videoId,
        ),
      );
    }
    await batch(statements);

    type QueueRow = { videoId: string; versionId: string; uploadedAt: number };
    type QueuePage = { items: QueueRow[]; nextCursor: { at: number; id: string } | null };
    const read = adminVideos.reviewQueue as (
      database: Db,
      page?: { limit: number; cursor?: { at: number; id: string } },
    ) => Promise<QueuePage | QueueRow[]>;
    const pageOf = async (page: { limit: number; cursor?: { at: number; id: string } }) => {
      const result = await read(db, page);
      if (Array.isArray(result)) return { items: result, nextCursor: null };
      return result;
    };

    const first = await pageOf({ limit: QUEUE_LIMIT });
    expect(first.items, `size=${first.items.length}`).toHaveLength(QUEUE_LIMIT);
    expect(first.nextCursor).not.toBeNull();
    const second = await pageOf(
      first.nextCursor ? { limit: QUEUE_LIMIT, cursor: first.nextCursor } : { limit: QUEUE_LIMIT },
    );
    expect(second.items).toHaveLength(QUEUE_VIDEOS - QUEUE_LIMIT);
    expect(second.nextCursor).toBeNull();
    const seen = [...first.items, ...second.items].map((row) => row.videoId);
    expect(new Set(seen).size).toBe(QUEUE_VIDEOS);
    expect(seen).toEqual([...seen].sort());
  });
});
