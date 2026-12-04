import { env } from 'cloudflare:test';
import { beforeEach, describe, expect, it } from 'vitest';
import {
  adminVideos,
  bidsRepo,
  createDb,
  knowledge,
  landingSharesRepo,
  library,
  personalizedLandingsRepo,
  rooms,
  users,
  type Db,
} from '../src/index.js';
import type { D1PreparedStatement } from '@cloudflare/workers-types';

/**
 * Plans and counts for the admin video list, the review queue, anonymised-mention
 * lookups, live shares, viewer forwards, notification filters, exception audit,
 * migration 0028 API/retention indexes, and O(1) batched repository loaders.
 * Synthetic rows only.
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

function expectNoTempSort(detail: string) {
  expect(detail, detail).not.toContain('USE TEMP B-TREE FOR ORDER BY');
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
      'personalized_landing_videos',
      'personalized_landings',
      'landing_doc_sessions',
      'landing_doc_codes',
      'landing_doc_opens',
      'landing_doc_recipients',
      'landing_doc_shares',
      'landing_opens',
      'bid_reviews',
      'bid_assets',
      'bid_shares',
      'bid_fields',
      'bids',
      'knowledge_chunks',
      'item_versions',
      'source_items',
      'knowledge_sources',
      'share_questions',
      'video_use_cases',
      'video_analysis',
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

describe('migration 0028 query plans eliminate scans and temp sorts', () => {
  it('indexes knowledge dedupe, listing, search and chunk previews', async () => {
    const bySha = await explain(
      `SELECT id FROM source_items WHERE tenant_id = ? AND content_sha256 = ?`,
      ['tenant-1', 'sha-abc'],
    );
    expectIndex(bySha, 'idx_source_items_tenant_sha');

    const listed = await explain(
      `SELECT id FROM source_items WHERE tenant_id = ? ORDER BY retrieved_at DESC, id DESC`,
      ['tenant-1'],
    );
    expectIndex(listed, 'idx_source_items_tenant_retrieved');
    expectNoTempSort(listed);

    const searchNoFts = await explain(
      `SELECT i.id, c.id, c.text
         FROM source_items i
         JOIN knowledge_chunks c ON c.item_id = i.id
           AND c.ordinal = (SELECT MIN(ordinal) FROM knowledge_chunks WHERE item_id = i.id)
        WHERE i.tenant_id = ?
        ORDER BY i.retrieved_at DESC, i.id
        LIMIT 40`,
      ['tenant-1'],
    );
    expectIndex(searchNoFts, 'idx_source_items_tenant_retrieved');
    expectIndex(searchNoFts, 'idx_knowledge_chunks_item_ordinal');

    const storedText = await explain(
      `SELECT text FROM knowledge_chunks WHERE item_id = ? ORDER BY ordinal ASC`,
      ['item-1'],
    );
    expectIndex(storedText, 'idx_knowledge_chunks_item_ordinal');
    expectNoTempSort(storedText);

    const previews = await explain(
      `SELECT item_id, text FROM knowledge_chunks WHERE item_id IN (?, ?, ?) ORDER BY item_id ASC, ordinal ASC`,
      ['item-1', 'item-2', 'item-3'],
    );
    expectIndex(previews, 'idx_knowledge_chunks_item_ordinal');
    expectNoTempSort(previews);
  });

  it('indexes shares listing, global analytics ranges, viewer lists and consent covering lookups', async () => {
    const shareList = await explain(
      `SELECT id FROM shares ORDER BY created_at DESC, id DESC LIMIT 25`,
    );
    expectIndex(shareList, 'idx_shares_created_at_id');
    expectNoTempSort(shareList);

    const sharesCreated = await explain(
      `SELECT count(*) FROM shares WHERE created_at BETWEEN ? AND ?`,
      [AT - 86_400_000, AT],
    );
    expectIndex(sharesCreated, 'idx_shares_created_at_id');

    const topSharers = await explain(
      `SELECT s.created_by, u.name, count(*) AS screenings
         FROM shares s JOIN users u ON u.id = s.created_by
        WHERE s.created_at BETWEEN ? AND ?
        GROUP BY s.created_by ORDER BY screenings DESC, s.created_by LIMIT 10`,
      [AT - 86_400_000, AT],
    );
    expectIndex(topSharers, 'idx_shares_created_at_id');

    const verified = await explain(
      `SELECT count(*) FROM viewers WHERE first_verified_at BETWEEN ? AND ?`,
      [AT - 86_400_000, AT],
    );
    expectIndex(verified, 'idx_viewers_first_verified_at');

    const shareViewers = await explain(
      `SELECT id FROM viewers WHERE share_id = ? ORDER BY last_seen_at DESC, id DESC LIMIT 50`,
      ['share-1'],
    );
    expectIndex(shareViewers, 'idx_viewers_share_last_seen');
    expectNoTempSort(shareViewers);

    const receipts = await explain(
      `SELECT id FROM viewer_consents ORDER BY decided_at DESC, id DESC LIMIT 50`,
    );
    expectIndex(receipts, 'idx_viewer_consents_decided');
    expectNoTempSort(receipts);

    const latestConsent = await explain(
      `SELECT vc.analytics FROM viewer_consents vc
        WHERE vc.viewer_id = ? AND vc.policy_version = ?
        ORDER BY vc.decided_at DESC, vc.id DESC LIMIT 1`,
      ['viewer-1', '2026-04'],
    );
    expect(latestConsent, latestConsent).toMatch(
      /USING COVERING INDEX idx_viewer_consents_viewer_policy_decided\b/,
    );
    expectNoTempSort(latestConsent);
  });

  it('indexes admin users, active admins, retention run audit, notifications and admin links', async () => {
    const userList = await explain(`SELECT id FROM users ORDER BY created_at ASC, id ASC LIMIT 50`);
    expectIndex(userList, 'idx_users_created_at_id');
    expectNoTempSort(userList);

    const activeAdmins = await explain(
      `SELECT id FROM users WHERE role = 'admin' AND disabled_at IS NULL`,
    );
    expectIndex(activeAdmins, 'idx_users_active_admins');

    const latestRetention = await explain(
      `SELECT id FROM audit_log
        WHERE action = 'retention.run' AND actor_type = 'system' AND actor_id IS NULL
        ORDER BY created_at DESC, id DESC LIMIT 1`,
    );
    expectIndex(latestRetention, 'idx_audit_log_action_created');
    expectNoTempSort(latestRetention);

    const allNotes = await explain(
      `SELECT id FROM notifications WHERE user_id = ? ORDER BY created_at DESC, id DESC LIMIT 50`,
      ['user-1'],
    );
    expectIndex(allNotes, 'idx_notifications_user_created');
    expectNoTempSort(allNotes);

    const adminLink = await explain(
      `UPDATE otp_challenges SET consumed_at = ?
        WHERE purpose = 'admin_link' AND code_hash = ? AND consumed_at IS NULL AND expires_at > ?`,
      [AT, 'hash-1', AT],
    );
    expectIndex(adminLink, 'idx_otp_challenges_admin_link_hash');
  });

  it('indexes every retention purge query without full table scans', async () => {
    const readNotes = await explain(
      `DELETE FROM notifications WHERE read_at IS NOT NULL AND read_at < ?`,
      [AT],
    );
    expectIndex(readNotes, 'idx_notifications_read_at');

    const oldOtp = await explain(`DELETE FROM otp_challenges WHERE created_at < ?`, [AT]);
    expectIndex(oldOtp, 'idx_otp_challenges_created_at');

    const oldSessions = await explain(
      `DELETE FROM sessions WHERE expires_at <= ? OR last_seen_at <= ?`,
      [AT, AT - 1000],
    );
    expectIndex(oldSessions, 'idx_sessions_expires_at');
    expectIndex(oldSessions, 'idx_sessions_last_seen_at');

    const purgeQuestions = await explain(
      `SELECT id FROM share_questions WHERE created_at < ? ORDER BY created_at, id LIMIT 100`,
      [AT],
    );
    expectIndex(purgeQuestions, 'idx_share_questions_created_at_id');
    expectNoTempSort(purgeQuestions);

    const purgeAssumptions = await explain(
      `SELECT id FROM assumption_entries WHERE first_stored_at < ? ORDER BY first_stored_at, id LIMIT 100`,
      [AT],
    );
    expectIndex(purgeAssumptions, 'idx_assumption_entries_first_stored');
    expectNoTempSort(purgeAssumptions);

    const purgeOpens = await explain(
      `SELECT share_id, viewer_id FROM calculator_opens WHERE first_stored_at < ? ORDER BY first_stored_at, share_id, viewer_id LIMIT 100`,
      [AT],
    );
    expectIndex(purgeOpens, 'idx_calculator_opens_first_stored');
    expectNoTempSort(purgeOpens);

    const purgeBriefs = await explain(
      `SELECT id FROM champion_briefs WHERE first_stored_at < ? ORDER BY first_stored_at, id LIMIT 100`,
      [AT],
    );
    expectIndex(purgeBriefs, 'idx_champion_briefs_first_stored');
    expectNoTempSort(purgeBriefs);

    const purgeClock = await explain(
      `SELECT kind, key FROM buyer_content_clock WHERE first_stored_at < ? ORDER BY first_stored_at, kind, key LIMIT 100`,
      [AT],
    );
    expectIndex(purgeClock, 'idx_buyer_content_clock_first_stored');
    expectNoTempSort(purgeClock);
  });

  it('indexes landings, detections, overdue facts, scope reviews and dev outbox', async () => {
    const opensLog = await explain(
      `SELECT id FROM landing_opens ORDER BY opened_at DESC, id DESC LIMIT 200`,
    );
    expectIndex(opensLog, 'idx_landing_opens_opened_at_id');
    expectNoTempSort(opensLog);

    const docOpens = await explain(
      `SELECT share_id, email, forwarded, created_at FROM landing_doc_opens
        WHERE share_id IN (?, ?) ORDER BY share_id ASC, created_at ASC, email ASC`,
      ['doc-share-1', 'doc-share-2'],
    );
    expectIndex(docOpens, 'idx_landing_doc_opens_share_created');
    expectNoTempSort(docOpens);

    const docSessions = await explain(`SELECT id FROM landing_doc_sessions WHERE share_id = ?`, [
      'doc-share-1',
    ]);
    expectIndex(docSessions, 'idx_landing_doc_sessions_share');

    const landingBoth = await explain(
      `SELECT id FROM personalized_landings
        WHERE customer = ? AND status = ? ORDER BY updated_at DESC, id DESC LIMIT 50`,
      ['mantu', 'published'],
    );
    expectIndex(landingBoth, 'idx_personalized_landings_customer_status_updated');
    expectNoTempSort(landingBoth);

    const landingStatus = await explain(
      `SELECT id FROM personalized_landings
        WHERE status = ? ORDER BY updated_at DESC, id DESC LIMIT 50`,
      ['published'],
    );
    expectIndex(landingStatus, 'idx_personalized_landings_status_updated');
    expectNoTempSort(landingStatus);

    const landingCustomer = await explain(
      `SELECT id FROM personalized_landings
        WHERE customer = ? ORDER BY updated_at DESC, id DESC LIMIT 50`,
      ['mantu'],
    );
    expectIndex(landingCustomer, 'idx_personalized_landings_customer_updated');
    expectNoTempSort(landingCustomer);

    const versionDetections = await explain(
      `SELECT d.id, c.name FROM detections d
         LEFT JOIN customers c ON c.id = d.matched_customer_id
        WHERE d.version_id = ?
        ORDER BY d.start_ms ASC, d.id ASC`,
      ['ver-1'],
    );
    expectIndex(versionDetections, 'idx_detections_version_start');
    expectNoTempSort(versionDetections);

    const overdueFacts = await explain(
      `SELECT id FROM company_facts
        WHERE tenant_id = ? AND review_due_at < ?
        ORDER BY review_due_at, subject`,
      ['tenant-1', AT],
    );
    expectIndex(overdueFacts, 'idx_company_facts_tenant_due');
    expectNoTempSort(overdueFacts);

    const openReviews = await explain(
      `SELECT id FROM scope_reviews WHERE status = 'open' ORDER BY created_at DESC`,
    );
    expectIndex(openReviews, 'idx_scope_reviews_status_created');
    expectNoTempSort(openReviews);

    const outboxTo = await explain(
      `SELECT id FROM dev_outbox WHERE to_email = ? ORDER BY created_at DESC, id DESC LIMIT 20`,
      ['person@example.test'],
    );
    expectIndex(outboxTo, 'idx_dev_outbox_to_created');
    expectNoTempSort(outboxTo);
  });
});

describe('batched repository loaders run in O(1) queries', () => {
  const BATCH_N = 25;

  it('loads landing-doc share recipients and opens in 2 queries across 25 shares', async () => {
    const counted = countingDatabase(env.DB);
    const db = createDb(counted.database);
    const admin = await users.create(db, {
      email: 'batch-shares@example.test',
      role: 'admin',
      createdAt: AT,
    });

    const shareIds: string[] = [];
    const stmts: D1PreparedStatement[] = [];
    for (let i = 0; i < BATCH_N; i += 1) {
      const id = `doc-share-${String(i).padStart(2, '0')}`;
      shareIds.push(id);
      stmts.push(
        env.DB.prepare(
          `INSERT INTO landing_doc_shares (id, page_id, created_by, token_hash, token_enc, expires_at, created_at)
           VALUES (?, 'mantu', ?, ?, ?, ?, ?)`,
        ).bind(id, admin.id, `hash-${i}`, `enc-${i}`, AT + 86_400_000, AT + i),
        env.DB.prepare(`INSERT INTO landing_doc_recipients (share_id, email) VALUES (?, ?)`).bind(
          id,
          `buyer-${i}@example.test`,
        ),
        env.DB.prepare(
          `INSERT INTO landing_doc_opens (id, share_id, email, forwarded, created_at) VALUES (?, ?, ?, 0, ?)`,
        ).bind(`open-a-${i}`, id, `buyer-${i}@example.test`, AT + 100 + i),
        env.DB.prepare(
          `INSERT INTO landing_doc_opens (id, share_id, email, forwarded, created_at) VALUES (?, ?, ?, 1, ?)`,
        ).bind(`open-b-${i}`, id, `fwd-${i}@example.test`, AT + 200 + i),
      );
    }
    await batch(stmts);

    counted.queries.length = 0;
    const [recipientsByShare, opensByShare] = await Promise.all([
      landingSharesRepo.recipientsForShares(db, shareIds),
      landingSharesRepo.opensForShares(db, shareIds),
    ]);

    expect(counted.queries).toHaveLength(2);
    expect(recipientsByShare.get('doc-share-00')).toEqual(['buyer-0@example.test']);
    expect(opensByShare.get('doc-share-00')).toEqual({
      opens: 2,
      forwarded: 1,
      opened: [
        { email: 'buyer-0@example.test', at: AT + 100 },
        { email: 'fwd-0@example.test', at: AT + 200 },
      ],
    });
    expect(opensByShare.size).toBe(BATCH_N);
  });

  it('loads bid fields in 1 query across 25 bids', async () => {
    const counted = countingDatabase(env.DB);
    const db = createDb(counted.database);
    const admin = await users.create(db, {
      email: 'batch-bids@example.test',
      role: 'admin',
      createdAt: AT,
    });

    const bidIds: string[] = [];
    const stmts: D1PreparedStatement[] = [];
    for (let i = 0; i < BATCH_N; i += 1) {
      const id = `bid-${String(i).padStart(2, '0')}`;
      bidIds.push(id);
      stmts.push(
        env.DB.prepare(
          `INSERT INTO bids (id, tenant_id, title, company, template_id, template_version, rfp_text, context, created_by, created_at, updated_at)
           VALUES (?, 'mantu', ?, 'mantu', 'proposal-v1', 1, 'rfp', 'ctx', ?, ?, ?)`,
        ).bind(id, `Bid ${i}`, admin.id, AT + i, AT + i),
        env.DB.prepare(
          `INSERT INTO bid_fields (bid_id, field_id, status, value, owner_section, rule)
           VALUES (?, 'f1', 'filled', 'ok', 'bid', 'register')`,
        ).bind(id),
        env.DB.prepare(
          `INSERT INTO bid_fields (bid_id, field_id, status, value, owner_section, rule)
           VALUES (?, 'f2', 'empty', '', 'bid', 'register')`,
        ).bind(id),
      );
    }
    await batch(stmts);

    counted.queries.length = 0;
    const fieldsByBid = await bidsRepo.fieldsForBids(db, bidIds);

    expect(counted.queries).toHaveLength(1);
    expect(fieldsByBid.size).toBe(BATCH_N);
    expect(bidsRepo.meter(fieldsByBid.get('bid-00') ?? [])).toEqual({ filled: 1, total: 2 });
  });

  it('loads published videos, summaries and use cases in 3 queries across 25 videos', async () => {
    const counted = countingDatabase(env.DB);
    const db = createDb(counted.database);
    const admin = await users.create(db, {
      email: 'batch-videos@example.test',
      role: 'admin',
      createdAt: AT,
    });

    const videoIds: string[] = [];
    const stmts: D1PreparedStatement[] = [];
    for (let i = 0; i < BATCH_N; i += 1) {
      const videoId = `batch-video-${String(i).padStart(2, '0')}`;
      const versionId = `batch-version-${String(i).padStart(2, '0')}`;
      videoIds.push(videoId);
      stmts.push(
        env.DB.prepare(
          `INSERT INTO videos (id, title, status, section, created_at, updated_at, published_at, synthetic)
           VALUES (?, ?, 'published', 'anonymised', ?, ?, ?, 1)`,
        ).bind(videoId, `Video ${i}`, AT + i, AT + i, AT + i),
        env.DB.prepare(
          `INSERT INTO video_versions (id, video_id, number, status, hls_prefix, created_at, created_by)
           VALUES (?, ?, 1, 'ready', ?, ?, ?)`,
        ).bind(versionId, videoId, `hls/${videoId}`, AT + i, admin.id),
        env.DB.prepare(
          `UPDATE videos SET current_version_id = ?, published_version_id = ? WHERE id = ?`,
        ).bind(versionId, versionId, videoId),
        env.DB.prepare(
          `INSERT INTO video_analysis (version_id, summary, chapters, created_at)
           VALUES (?, ?, ?, ?)`,
        ).bind(
          versionId,
          `Summary ${i}`,
          JSON.stringify([{ startMs: 0, title: `Intro ${i}` }]),
          AT + i,
        ),
      );
    }
    await batch(stmts);

    counted.queries.length = 0;
    const publishedMap = await library.findPublishedMany(db, videoIds);
    const videoRows = videoIds
      .map((id) => publishedMap.get(id)?.video)
      .filter((v): v is NonNullable<typeof v> => v !== undefined);
    const summaries = await library.publishedSummariesFor(db, videoRows);

    expect(counted.queries).toHaveLength(3);
    expect(publishedMap.size).toBe(BATCH_N);
    expect(summaries.get('batch-video-00')).toEqual({
      summary: 'Summary 0',
      chapters: [{ startMs: 0, title: 'Intro 0' }],
      useCases: [],
    });
  });

  it('loads visible knowledge items and ordered previews in 2 queries across 25 items', async () => {
    const counted = countingDatabase(env.DB);
    const db = createDb(counted.database);
    const owner = await users.create(db, {
      email: 'batch-owner@example.test',
      role: 'member',
      createdAt: AT,
    });
    const other = await users.create(db, {
      email: 'batch-other@example.test',
      role: 'member',
      createdAt: AT + 1,
    });

    await env.DB.prepare(
      `INSERT INTO knowledge_sources (id, tenant_id, adapter, name, created_at, created_by)
       VALUES ('src-upload', 'mantu', 'upload', 'Upload', ?, ?)`,
    )
      .bind(AT, owner.id)
      .run();

    const itemIds: string[] = [];
    const stmts: D1PreparedStatement[] = [];
    for (let i = 0; i < BATCH_N; i += 1) {
      const itemId = `k-item-${String(i).padStart(2, '0')}`;
      const verId = `k-ver-${String(i).padStart(2, '0')}`;
      itemIds.push(itemId);
      const confidentiality = i === 0 ? 'internal' : 'external';
      stmts.push(
        env.DB.prepare(
          `INSERT INTO source_items (
             id, tenant_id, source_id, adapter, kind, label, confidentiality, locator, title,
             retrieved_at, retrieved_by, owner_user_id, content_sha256, rights, created_at, updated_at
           ) VALUES (?, 'mantu', 'src-upload', 'upload', 'proposal', 'sales_knowledge', ?, '{}', ?, ?, ?, ?, ?, '{}', ?, ?)`,
        ).bind(itemId, confidentiality, `Doc ${i}`, AT + i, owner.id, owner.id, `sha-${i}`, AT, AT),
        env.DB.prepare(
          `INSERT INTO item_versions (id, tenant_id, item_id, content_sha256, byte_size, media_type, created_at, retrieved_at, retrieved_by)
           VALUES (?, 'mantu', ?, ?, 10, 'text/plain', ?, ?, ?)`,
        ).bind(verId, itemId, `sha-${i}`, AT, AT, owner.id),
        env.DB.prepare(
          `INSERT INTO knowledge_chunks (id, tenant_id, item_id, version_id, ordinal, text, token_count)
           VALUES (?, 'mantu', ?, ?, 1, ?, 2)`,
        ).bind(`kc-${i}-1`, itemId, verId, `Second ${i}`),
        env.DB.prepare(
          `INSERT INTO knowledge_chunks (id, tenant_id, item_id, version_id, ordinal, text, token_count)
           VALUES (?, 'mantu', ?, ?, 0, ?, 2)`,
        ).bind(`kc-${i}-0`, itemId, verId, `First ${i}`),
      );
    }
    await batch(stmts);

    counted.queries.length = 0;
    const visible = await knowledge.findKnowledgeByIds(db, 'mantu', itemIds, {
      userId: other.id,
      admin: false,
    });
    const previews = await knowledge.knowledgePreviewsFor(db, [...visible.keys()]);

    expect(counted.queries).toHaveLength(2);
    expect(visible.has('k-item-00')).toBe(false);
    expect(visible.size).toBe(BATCH_N - 1);
    expect(previews.get('k-item-01')?.text).toBe('First 1\n\nSecond 1');
  });

  it('counts screening questions and landing videos in 1 query each across 25 parents', async () => {
    const counted = countingDatabase(env.DB);
    const db = createDb(counted.database);
    const admin = await users.create(db, {
      email: 'batch-counts@example.test',
      role: 'admin',
      createdAt: AT,
    });

    const shareIds: string[] = [];
    const landingIds: string[] = [];
    const stmts: D1PreparedStatement[] = [
      env.DB.prepare(
        `INSERT INTO videos (id, title, status, created_at, updated_at, synthetic)
         VALUES ('count-video-1', 'V1', 'published', ?, ?, 1)`,
      ).bind(AT, AT),
      env.DB.prepare(
        `INSERT INTO videos (id, title, status, created_at, updated_at, synthetic)
         VALUES ('count-video-2', 'V2', 'published', ?, ?, 1)`,
      ).bind(AT, AT),
    ];

    for (let i = 0; i < BATCH_N; i += 1) {
      const shareId = `cnt-share-${String(i).padStart(2, '0')}`;
      const viewerId = `cnt-viewer-${String(i).padStart(2, '0')}`;
      const landingId = `cnt-landing-${String(i).padStart(2, '0')}`;
      shareIds.push(shareId);
      landingIds.push(landingId);
      stmts.push(
        env.DB.prepare(
          `INSERT INTO shares (id, token_hash, created_by, created_at) VALUES (?, ?, ?, ?)`,
        ).bind(shareId, `tok-${i}`, admin.id, AT + i),
        env.DB.prepare(
          `INSERT INTO viewers (id, share_id, email, domain, origin, first_verified_at, last_seen_at)
           VALUES (?, ?, ?, 'example.test', 'invited', ?, ?)`,
        ).bind(viewerId, shareId, `v-${i}@example.test`, AT + i, AT + i),
        env.DB.prepare(
          `INSERT INTO share_questions (id, share_id, viewer_id, body, status, created_at)
           VALUES (?, ?, ?, 'Q1', 'open', ?)`,
        ).bind(`q-${i}-1`, shareId, viewerId, AT + i),
        env.DB.prepare(
          `INSERT INTO share_questions (id, share_id, viewer_id, body, status, created_at)
           VALUES (?, ?, ?, 'Q2', 'open', ?)`,
        ).bind(`q-${i}-2`, shareId, viewerId, AT + i + 1),
        env.DB.prepare(
          `INSERT INTO personalized_landings (id, slug, customer, title, spec_json, pack_json, quality_json, created_by, created_at, updated_at)
           VALUES (?, ?, 'mantu', 'Title', '{}', '{}', '{}', ?, ?, ?)`,
        ).bind(landingId, `slug-${i}`, admin.id, AT + i, AT + i),
        env.DB.prepare(
          `INSERT INTO personalized_landing_videos (landing_id, video_id, position) VALUES (?, 'count-video-1', 0)`,
        ).bind(landingId),
        env.DB.prepare(
          `INSERT INTO personalized_landing_videos (landing_id, video_id, position) VALUES (?, 'count-video-2', 1)`,
        ).bind(landingId),
      );
    }
    await batch(stmts);

    counted.queries.length = 0;
    const [qCounts, vCounts] = await Promise.all([
      rooms.questionCountsForShares(db, shareIds),
      personalizedLandingsRepo.videoCountsForLandings(db, landingIds),
    ]);

    expect(counted.queries).toHaveLength(2);
    expect(qCounts.get('cnt-share-00')).toBe(2);
    expect(qCounts.size).toBe(BATCH_N);
    expect(vCounts.get('cnt-landing-00')).toBe(2);
    expect(vCounts.size).toBe(BATCH_N);
  });
});
