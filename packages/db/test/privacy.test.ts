import { env } from 'cloudflare:test';
import { hmacSha256Hex, knowledgeOriginalKey, knowledgeTextKey, sha256Hex } from '@vision/core';
import { beforeEach, describe, expect, it } from 'vitest';
import { createDb, privacy, type AuditEntry } from '../src/index.js';

// Vite inlines the procedure. tsc has no loader for the query suffix.
// @ts-expect-error raw markdown import
import dsarDoc from '../../../docs/gdpr/dsar-procedure.md?raw';
// @ts-expect-error raw source import
import privacySrc from '../src/repos/privacy.ts?raw';
// @ts-expect-error raw markdown import
import deployDoc from '../../../docs/deploy-cloudflare.md?raw';

const db = createDb(env.DB);
const NOW = 1_700_000_000_000;
const ERASE_PEPPER = 'test-otp-pepper-0123456789abcdef0123456789ab';
const EMAIL = 'ada.viewer@example.test';
const LOOKALIKE = 'joada.viewer@example.test';
const STAFF_ID = 'staff-erase-1';
const OTHER_STAFF = 'staff-keep-1';

const auditEntry = (): AuditEntry => ({
  actorType: 'user',
  actorId: 'user-staff',
  action: 'privacy.erase',
  targetType: 'privacy',
  targetId: 'erase',
  metadata: { emailSha256: 'synthetic-hash' },
  at: NOW,
});

const ERASE_TENANT = 'local';
const ERASE_ACTOR = 'user-staff';

function eraseScope(objects?: { delete(key: string): Promise<void> }) {
  return {
    tenantId: ERASE_TENANT,
    actorId: ERASE_ACTOR,
    pepper: ERASE_PEPPER,
    ...(objects ? { objects } : {}),
  };
}

const run = (sql: string, ...binds: unknown[]) =>
  env.DB.prepare(sql)
    .bind(...binds)
    .run();

const all = async <T>(sql: string, ...binds: unknown[]) =>
  (
    await env.DB.prepare(sql)
      .bind(...binds)
      .all<T>()
  ).results;

const one = async <T>(sql: string, ...binds: unknown[]) =>
  env.DB.prepare(sql)
    .bind(...binds)
    .first<T>();

/** Tables a privacy test writes, children before parents. */
const PRIVACY_TABLES = [
  'privacy_erase_jobs',
  'knowledge_chunks',
  'item_versions',
  'source_items',
  'knowledge_sources',
  'assumption_entries',
  'calculator_opens',
  'champion_briefs',
  'buyer_content_clock',
  'view_events',
  'view_stats',
  'viewer_sessions',
  'viewer_consents',
  'share_questions',
  'notifications',
  'audit_log',
  'dev_outbox',
  'otp_challenges',
  'rate_limits',
  'viewers',
  'share_recipients',
  'share_items',
  'shares',
  'video_analysis',
  'detections',
  'search_chunks',
  'video_versions',
  'uploads',
  'source_files',
  'videos',
  'customers',
  'access_scopes',
  'scope_decisions',
  'scope_reviews',
  'sessions',
  'user_roles',
  'roles',
  'users',
];

async function clearPrivacyTables() {
  await env.DB.exec('DROP TRIGGER IF EXISTS fail_privacy_audit');
  await env.DB.exec('DROP TRIGGER IF EXISTS fail_privacy_viewer');
  await env.DB.exec('DROP TRIGGER IF EXISTS fail_purge_a');
  await env.DB.prepare(
    'UPDATE videos SET current_version_id = NULL, published_version_id = NULL',
  ).run();
  await env.DB.batch(PRIVACY_TABLES.map((table) => env.DB.prepare(`DELETE FROM ${table}`)));
}

beforeEach(clearPrivacyTables);

async function seedStaff(id: string, email: string) {
  await run(
    `INSERT INTO users (id, email, name, role, created_at) VALUES (?, ?, 'Synthetic Person', 'member', ?)`,
    id,
    email,
    NOW,
  );
}

async function seedShare(id: string, ownerId: string, title: string, message: string) {
  await run(
    `INSERT INTO shares (id, token_hash, created_by, title, message, created_at) VALUES (?, ?, ?, ?, ?, ?)`,
    id,
    `hash-${id}`,
    ownerId,
    title,
    message,
    NOW,
  );
}

async function seedViewer(id: string, shareId: string, email: string) {
  await run(
    `INSERT INTO viewers (id, share_id, email, domain, origin, first_verified_at, last_seen_at)
     VALUES (?, ?, ?, 'example.test', 'invited', ?, ?)`,
    id,
    shareId,
    email,
    NOW,
    NOW,
  );
}

/** A viewer, a notification, an audit mention and an outbox row, all naming EMAIL. */
async function seedQuoted() {
  await seedStaff('user-staff', 'staff@example.test');
  await seedShare('S1', 'user-staff', 'Screening', 'A note');
  await seedViewer('VW1', 'S1', EMAIL);
  await run(
    `INSERT INTO notifications (id, user_id, kind, payload, created_at) VALUES ('N1', 'user-staff', 'share_forwarded', ?, ?)`,
    JSON.stringify({ email: EMAIL }),
    NOW,
  );
  await run(
    `INSERT INTO audit_log (id, actor_type, action, metadata, created_at) VALUES ('A1', 'user', 'share.create', ?, ?)`,
    JSON.stringify({ note: `to ${EMAIL}` }),
    NOW,
  );
  await run(
    `INSERT INTO dev_outbox (id, to_email, subject, html, text, created_at) VALUES ('M1', ?, 'Hello', '<p>x</p>', ?, ?)`,
    EMAIL,
    `Hello ${EMAIL}`,
    NOW,
  );
}

describe('erase writes the completion audit only when the job finishes', () => {
  it('leaves the job open when the completion audit cannot be stored, then finishes on retry', async () => {
    await seedQuoted();
    await env.DB.exec(
      `CREATE TRIGGER fail_privacy_audit BEFORE INSERT ON audit_log WHEN NEW.action = 'privacy.erase' BEGIN SELECT RAISE(ABORT, 'audit down'); END`,
    );
    await expect(privacy.erase(db, EMAIL, auditEntry(), eraseScope())).rejects.toThrow(
      /audit down/,
    );

    expect(
      await all<{ id: string }>(`SELECT id FROM audit_log WHERE action = 'privacy.erase'`),
    ).toEqual([]);
    expect(
      await one<{ status: string; attempts: number }>(
        'SELECT status, attempts FROM privacy_erase_jobs',
      ),
    ).toEqual({ status: 'open', attempts: 1 });

    await env.DB.exec('DROP TRIGGER IF EXISTS fail_privacy_audit');
    await privacy.erase(db, EMAIL, auditEntry(), eraseScope());
    const rows = await all<{ metadata: string }>(
      `SELECT metadata FROM audit_log WHERE action = 'privacy.erase'`,
    );
    expect(rows).toHaveLength(1);
    expect(JSON.parse(rows[0]!.metadata)).toEqual({ emailSha256: 'synthetic-hash' });
    expect(rows[0]!.metadata).not.toContain(EMAIL);
    expect(await one<{ status: string }>('SELECT status FROM privacy_erase_jobs')).toEqual({
      status: 'complete',
    });
  });

  it('writes no completion audit when anonymising the viewer fails', async () => {
    await seedQuoted();
    await env.DB.exec(
      `CREATE TRIGGER fail_privacy_viewer BEFORE UPDATE ON viewers BEGIN SELECT RAISE(ABORT, 'viewer down'); END`,
    );
    await expect(privacy.erase(db, EMAIL, auditEntry(), eraseScope())).rejects.toThrow(
      /viewer down/,
    );

    expect(await one<{ email: string }>('SELECT email FROM viewers WHERE id = ?', 'VW1')).toEqual({
      email: EMAIL,
    });
    expect(
      await all<{ id: string }>(`SELECT id FROM audit_log WHERE action = 'privacy.erase'`),
    ).toEqual([]);
    expect(
      await one<{ status: string; attempts: number; viewers: number; emailSha256: string }>(
        'SELECT status, attempts, viewers, email_sha256 AS emailSha256 FROM privacy_erase_jobs',
      ),
    ).toEqual({
      status: 'open',
      attempts: 1,
      viewers: 1,
      emailSha256: await privacy.eraseJobKey(ERASE_PEPPER, EMAIL, ERASE_TENANT),
    });
  });

  it('leaves notifications, outbox and audit metadata unchanged when the viewer update fails', async () => {
    await seedQuoted();
    const notifications = () => all('SELECT id, payload FROM notifications ORDER BY id');
    const audits = () => all('SELECT id, action, metadata FROM audit_log ORDER BY id');
    const outbox = () =>
      all('SELECT id, to_email AS toEmail, subject, text, html FROM dev_outbox ORDER BY id');
    const before = {
      notifications: await notifications(),
      audits: await audits(),
      outbox: await outbox(),
    };
    await env.DB.exec(
      `CREATE TRIGGER fail_privacy_viewer BEFORE UPDATE ON viewers BEGIN SELECT RAISE(ABORT, 'viewer down'); END`,
    );

    await expect(privacy.erase(db, EMAIL, auditEntry(), eraseScope())).rejects.toThrow(
      /viewer down/,
    );

    expect(await one<{ email: string }>('SELECT email FROM viewers WHERE id = ?', 'VW1')).toEqual({
      email: EMAIL,
    });
    expect(await notifications()).toEqual(before.notifications);
    expect(await audits()).toEqual(before.audits);
    expect(await outbox()).toEqual(before.outbox);
  });

  it('deletes vectors only after the D1 batch commits, and a failure is retried', async () => {
    await seedStaff('user-staff', 'staff@example.test');
    await run(
      `INSERT INTO videos (id, title, status, created_at, updated_at) VALUES ('V-vec', 'Clip', 'published', ?, ?)`,
      NOW,
      NOW,
    );
    await run(
      `INSERT INTO video_versions (id, video_id, number, status, created_at) VALUES ('VER-vec', 'V-vec', 1, 'ready', ?)`,
      NOW,
    );
    await run(
      `INSERT INTO search_chunks (id, video_id, version_id, kind, text) VALUES ('CH-vec', 'V-vec', 'VER-vec', 'transcript', ?)`,
      `Notes ${EMAIL} here`,
    );
    const deleted: string[][] = [];
    let calls = 0;
    const search = {
      async deleteByIds(ids: string[]) {
        calls += 1;
        if (calls === 1) throw new Error('vector down');
        deleted.push(ids);
      },
    };

    await expect(
      privacy.erase(db, EMAIL, auditEntry(), { ...eraseScope(), search }),
    ).rejects.toThrow(/vector/);
    expect(
      await one<{ text: string }>('SELECT text FROM search_chunks WHERE id = ?', 'CH-vec'),
    ).toEqual({ text: 'Notes erased here' });
    expect(await one<{ status: string }>('SELECT status FROM privacy_erase_jobs')).toEqual({
      status: 'open',
    });

    await privacy.erase(db, EMAIL, auditEntry(), { ...eraseScope(), search });
    expect(deleted).toEqual([['CH-vec']]);
    expect(await one<{ status: string }>('SELECT status FROM privacy_erase_jobs')).toEqual({
      status: 'complete',
    });
  });
});

/** Business rows plus the completion audit, without attempt bookkeeping. */
async function eraseEndState() {
  return {
    viewers: await all('SELECT id, email, domain FROM viewers ORDER BY id'),
    notifications: await all('SELECT id, payload FROM notifications ORDER BY id'),
    keptAudits: await all(
      `SELECT id, action, metadata FROM audit_log WHERE action != 'privacy.erase' ORDER BY id`,
    ),
    completionAudits: await all<{ action: string; metadata: string }>(
      `SELECT action, metadata FROM audit_log WHERE action = 'privacy.erase' ORDER BY metadata`,
    ),
    outbox: await all('SELECT id, to_email AS toEmail, text FROM dev_outbox ORDER BY id'),
  };
}

describe('erase resumes after a kill', () => {
  it('a retry after a midway failure matches one clean run, with one completion audit', async () => {
    await seedQuoted();
    await privacy.erase(db, EMAIL, auditEntry(), eraseScope());
    const clean = await eraseEndState();

    await clearPrivacyTables();
    await seedQuoted();
    await env.DB.exec(
      `CREATE TRIGGER fail_privacy_viewer BEFORE UPDATE ON viewers BEGIN SELECT RAISE(ABORT, 'viewer down'); END`,
    );
    await expect(privacy.erase(db, EMAIL, auditEntry(), eraseScope())).rejects.toThrow(
      /viewer down/,
    );
    expect(
      await one<{ status: string; attempts: number; viewers: number }>(
        'SELECT status, attempts, viewers FROM privacy_erase_jobs',
      ),
    ).toEqual({ status: 'open', attempts: 1, viewers: 1 });

    await env.DB.exec('DROP TRIGGER IF EXISTS fail_privacy_viewer');
    await privacy.erase(db, EMAIL, auditEntry(), eraseScope());

    const retried = await eraseEndState();
    expect(retried).toEqual(clean);
    expect(retried.completionAudits).toHaveLength(1);
    expect(retried.completionAudits[0]!.metadata).not.toContain(EMAIL);
    expect(
      await one<{ status: string; attempts: number }>(
        'SELECT status, attempts FROM privacy_erase_jobs',
      ),
    ).toEqual({ status: 'complete', attempts: 2 });

    await privacy.erase(db, EMAIL, auditEntry(), eraseScope());
    expect((await eraseEndState()).completionAudits).toEqual(clean.completionAudits);
    expect(
      await one<{ status: string; attempts: number }>(
        'SELECT status, attempts FROM privacy_erase_jobs',
      ),
    ).toEqual({ status: 'complete', attempts: 2 });
  });
});

describe('export includes the buyer rows erase deletes', () => {
  it('returns assumption entries, champion briefs and calculator opens for that viewer only', async () => {
    await seedStaff('user-staff', 'staff@example.test');
    await seedShare('S1', 'user-staff', 'Screening', 'A note');
    await seedViewer('VW1', 'S1', EMAIL);
    await seedViewer('VW2', 'S1', LOOKALIKE);
    await run(
      `INSERT INTO assumption_entries (id, share_id, viewer_id, assumption_id, value, unit, first_stored_at)
       VALUES ('AE1', 'S1', 'VW1', 'days', 12, 'days', 50), ('AE2', 'S1', 'VW2', 'days', 3, 'days', 51)`,
    );
    await run(
      `INSERT INTO champion_briefs (id, share_id, viewer_id, status, body, first_stored_at)
       VALUES ('CB1', 'S1', 'VW1', 'draft', 'Synthetic brief for the buyer.', 60),
              ('CB2', 'S1', 'VW2', 'draft', 'Someone else.', 61)`,
    );
    await run(
      `INSERT INTO calculator_opens (share_id, viewer_id, first_stored_at) VALUES ('S1', 'VW1', 70), ('S1', 'VW2', 71)`,
    );

    const data = await privacy.exportFor(db, EMAIL);
    expect(data.assumptionEntries).toEqual([
      {
        id: 'AE1',
        shareId: 'S1',
        viewerId: 'VW1',
        assumptionId: 'days',
        value: 12,
        unit: 'days',
        firstStoredAt: 50,
      },
    ]);
    expect(data.championBriefs).toEqual([
      {
        id: 'CB1',
        shareId: 'S1',
        viewerId: 'VW1',
        status: 'draft',
        body: 'Synthetic brief for the buyer.',
        firstStoredAt: 60,
        releasedAt: null,
      },
    ]);
    expect(data.calculatorOpens).toEqual([{ shareId: 'S1', viewerId: 'VW1', firstStoredAt: 70 }]);
    expect(JSON.stringify(data)).not.toContain(LOOKALIKE);
    expect(JSON.stringify(data)).not.toContain('Someone else.');

    await privacy.erase(db, EMAIL, auditEntry(), eraseScope());
    expect(await all('SELECT id FROM assumption_entries')).toEqual([{ id: 'AE2' }]);
    expect(await all('SELECT id FROM champion_briefs')).toEqual([{ id: 'CB2' }]);
    expect(await all('SELECT viewer_id AS viewerId FROM calculator_opens')).toEqual([
      { viewerId: 'VW2' },
    ]);
  });
});

const RIGHTS =
  '{"status":"unreviewed","audience":null,"channels":[],"expiresAt":null,"reviewDueAt":null}';
const SHA = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';

async function seedKnowledge() {
  await seedStaff('user-staff', 'staff@example.test');
  await seedStaff('user-ada', EMAIL);
  await seedShare('S1', 'user-staff', `Notes for ${EMAIL}`, `Please welcome ${EMAIL}.`);
  await seedShare('S2', 'user-staff', `Notes for ${LOOKALIKE}`, `See ${EMAIL}.au later`);
  await seedViewer('VW1', 'S1', EMAIL);
  await run(
    `INSERT INTO videos (id, title, status, created_at, updated_at) VALUES ('V1', 'Demo', 'published', ?, ?)`,
    NOW,
    NOW,
  );
  await run(
    `INSERT INTO video_versions (id, video_id, number, status, created_at) VALUES ('VER1', 'V1', 1, 'ready', ?)`,
    NOW,
  );
  await run(
    `INSERT INTO video_analysis (version_id, transcript, created_at) VALUES ('VER1', ?, ?)`,
    JSON.stringify([{ startMs: 0, endMs: 1000, text: `Spoken ${EMAIL}` }]),
    NOW,
  );
  await run(
    `INSERT INTO view_stats (share_id, viewer_id, video_id, opens, plays, watched_ms, max_position_ms, completed, last_at)
     VALUES ('S1', 'VW1', 'V1', 4, 2, 5000, 4000, 0, ?)`,
    NOW,
  );
  await run(
    `INSERT INTO knowledge_sources (id, tenant_id, adapter, name, created_at, created_by)
     VALUES ('upload', 'local', 'upload', 'Upload', ?, 'user-staff')`,
    NOW,
  );
  await run(
    `INSERT INTO source_items (
       id, tenant_id, source_id, adapter, kind, label, confidentiality, client, locator, title, author,
       retrieved_at, retrieved_by, owner_user_id, content_sha256, rights, created_at, updated_at
     ) VALUES (
       'item-ada', 'local', 'upload', 'upload', 'proposal', 'sales_knowledge', 'internal', ?,
       '{"adapter":"upload","filename":"note.txt","mediaType":"text/plain","byteSize":12}',
       ?, ?, ?, 'user-staff', 'user-ada', ?, ?, ?, ?
     )`,
    `Ada (${EMAIL})`,
    `Proposal for ${EMAIL}`,
    EMAIL,
    NOW,
    SHA,
    RIGHTS,
    NOW,
    NOW,
  );
  await run(
    `INSERT INTO source_items (
       id, tenant_id, source_id, adapter, kind, label, confidentiality, client, locator, title, author,
       retrieved_at, retrieved_by, owner_user_id, content_sha256, rights, created_at, updated_at
     ) VALUES (
       'item-other', 'local', 'upload', 'upload', 'proposal', 'sales_knowledge', 'internal', 'Other',
       '{"adapter":"upload","filename":"other.txt","mediaType":"text/plain","byteSize":12}',
       'Untouched', ?, ?, 'user-staff', 'user-staff', ?, ?, ?, ?
     )`,
    LOOKALIKE,
    NOW,
    'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
    RIGHTS,
    NOW,
    NOW,
  );
  await run(
    `INSERT INTO item_versions (id, tenant_id, item_id, content_sha256, byte_size, media_type, created_at, retrieved_at, retrieved_by)
     VALUES ('ver-ada', 'local', 'item-ada', ?, 12, 'text/plain', ?, ?, 'user-staff'),
            ('ver-other', 'local', 'item-other', ?, 12, 'text/plain', ?, ?, 'user-staff')`,
    SHA,
    NOW,
    NOW,
    'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
    NOW,
    NOW,
  );
  await run(
    `INSERT INTO knowledge_chunks (id, tenant_id, item_id, version_id, ordinal, heading, text, token_count)
     VALUES ('chunk-ada', 'local', 'item-ada', 'ver-ada', 0, ?, ?, 8),
            ('chunk-other', 'local', 'item-other', 'ver-other', 0, 'Other', ?, 8)`,
    `From ${EMAIL}`,
    `Email ${EMAIL} about the rollout.`,
    `Email ${LOOKALIKE} about something else.`,
  );
}

describe('viewer erase covers free text the address can sit in', () => {
  it('redacts share title and message, chunk text and heading, and source author, client and title', async () => {
    await seedKnowledge();
    const exported = await privacy.exportFor(db, EMAIL);
    expect(exported.shareTexts).toEqual([
      { id: 'S1', title: `Notes for ${EMAIL}`, message: `Please welcome ${EMAIL}.` },
    ]);
    expect(exported.knowledgeChunks).toEqual([
      {
        id: 'chunk-ada',
        itemId: 'item-ada',
        heading: `From ${EMAIL}`,
        text: `Email ${EMAIL} about the rollout.`,
      },
    ]);
    expect(exported.sourceFields).toEqual([
      {
        id: 'item-ada',
        author: EMAIL,
        client: `Ada (${EMAIL})`,
        title: `Proposal for ${EMAIL}`,
      },
    ]);
    expect(exported.knowledgeObjects).toEqual([
      {
        itemId: 'item-ada',
        keys: [knowledgeOriginalKey('item-ada'), knowledgeTextKey('item-ada')],
      },
    ]);

    await privacy.erase(db, EMAIL, auditEntry(), eraseScope(new FakeBucket([])));

    expect(
      await all<{ id: string; title: string; message: string }>(
        'SELECT id, title, message FROM shares ORDER BY id',
      ),
    ).toEqual([
      { id: 'S1', title: 'Notes for erased', message: 'Please welcome erased.' },
      { id: 'S2', title: `Notes for ${LOOKALIKE}`, message: `See ${EMAIL}.au later` },
    ]);
    expect(
      await all<{ id: string; heading: string; text: string }>(
        'SELECT id, heading, text FROM knowledge_chunks ORDER BY id',
      ),
    ).toEqual([
      { id: 'chunk-ada', heading: 'From erased', text: 'Email erased about the rollout.' },
      {
        id: 'chunk-other',
        heading: 'Other',
        text: `Email ${LOOKALIKE} about something else.`,
      },
    ]);
    expect(
      await all<{ id: string; author: string; client: string; title: string }>(
        'SELECT id, author, client, title FROM source_items ORDER BY id',
      ),
    ).toEqual([
      { id: 'item-ada', author: 'erased', client: 'Ada (erased)', title: 'Proposal for erased' },
      { id: 'item-other', author: LOOKALIKE, client: 'Other', title: 'Untouched' },
    ]);
    const indexed = await one<{ n: number }>(
      `SELECT count(*) AS n FROM knowledge_fts WHERE knowledge_fts MATCH ?`,
      `"${EMAIL}"`,
    );
    expect(indexed?.n).toBe(0);

    const stats = await one<{ opens: number; plays: number; watched_ms: number }>(
      'SELECT opens, plays, watched_ms FROM view_stats WHERE viewer_id = ?',
      'VW1',
    );
    expect(stats).toEqual({ opens: 4, plays: 2, watched_ms: 5000 });
    expect(
      await one<{ transcript: string }>(
        'SELECT transcript FROM video_analysis WHERE version_id = ?',
        'VER1',
      ),
    ).toEqual({
      transcript: JSON.stringify([{ startMs: 0, endMs: 1000, text: `Spoken ${EMAIL}` }]),
    });

    await privacy.erase(db, EMAIL, auditEntry(), eraseScope(new FakeBucket([])));
    expect(await one<{ title: string }>('SELECT title FROM shares WHERE id = ?', 'S1')).toEqual({
      title: 'Notes for erased',
    });
  });
});

/** A bucket double. `delete` of a missing key does nothing. `failAfter` throws once that many deletes have succeeded. */
class FakeBucket {
  readonly objects = new Map<string, string>();
  readonly deleted: string[] = [];
  failAfter = Number.POSITIVE_INFINITY;
  private attempts = 0;

  constructor(keys: string[]) {
    for (const key of keys) this.objects.set(key, 'bytes');
  }

  async delete(key: string): Promise<void> {
    this.attempts += 1;
    if (this.attempts > this.failAfter) throw new Error('bucket down');
    this.deleted.push(key);
    this.objects.delete(key);
  }
}

describe('erase deletes only the stored knowledge objects', () => {
  it('finishes a partial delete on retry and leaves other people and shared media', async () => {
    await seedKnowledge();
    const adaOriginal = knowledgeOriginalKey('item-ada');
    const adaText = knowledgeTextKey('item-ada');
    const otherOriginal = knowledgeOriginalKey('item-other');
    const otherText = knowledgeTextKey('item-other');
    const video = 'videos/V1/versions/VER1/source/clip.mp4';
    const bucket = new FakeBucket([adaOriginal, adaText, otherOriginal, otherText, video]);
    bucket.failAfter = 1;

    await expect(privacy.erase(db, EMAIL, auditEntry(), eraseScope(bucket))).rejects.toThrow(
      /bucket down/,
    );
    expect(bucket.objects.has(adaOriginal)).toBe(false);
    expect(bucket.objects.has(adaText)).toBe(true);
    expect(bucket.objects.has(otherOriginal)).toBe(true);
    expect(bucket.objects.has(otherText)).toBe(true);
    expect(bucket.objects.has(video)).toBe(true);
    expect(await one<{ title: string }>('SELECT title FROM shares WHERE id = ?', 'S1')).toEqual({
      title: `Notes for ${EMAIL}`,
    });
    expect(
      await all<{ id: string }>(`SELECT id FROM audit_log WHERE action = 'privacy.erase'`),
    ).toEqual([]);

    bucket.failAfter = Number.POSITIVE_INFINITY;
    await privacy.erase(db, EMAIL, auditEntry(), eraseScope(bucket));

    expect(bucket.objects.has(adaOriginal)).toBe(false);
    expect(bucket.objects.has(adaText)).toBe(false);
    expect(bucket.objects.has(otherOriginal)).toBe(true);
    expect(bucket.objects.has(otherText)).toBe(true);
    expect(bucket.objects.has(video)).toBe(true);
    expect(bucket.deleted).toEqual([adaOriginal, adaOriginal, adaText]);
    expect(await one<{ title: string }>('SELECT title FROM shares WHERE id = ?', 'S1')).toEqual({
      title: 'Notes for erased',
    });
    expect(
      await all<{ id: string }>(`SELECT id FROM audit_log WHERE action = 'privacy.erase'`),
    ).toHaveLength(1);
  });
});

async function seedPlainItem(
  id: string,
  ownerId: string,
  retrievedBy: string,
  sha: string,
  tenant = 'local',
) {
  await run(
    `INSERT INTO source_items (
       id, tenant_id, source_id, adapter, kind, label, confidentiality, client, locator, title, author,
       retrieved_at, retrieved_by, owner_user_id, content_sha256, rights, created_at, updated_at
     ) VALUES (
       ?, ?, 'upload', 'upload', 'proposal', 'sales_knowledge', 'internal', 'Acme',
       '{"adapter":"upload","filename":"note.txt","mediaType":"text/plain","byteSize":12}',
       'Account notes', 'Pat Example', ?, ?, ?, ?, ?, ?, ?
     )`,
    id,
    tenant,
    NOW,
    retrievedBy,
    ownerId,
    sha,
    RIGHTS,
    NOW,
    NOW,
  );
  await run(
    `INSERT INTO item_versions (id, tenant_id, item_id, content_sha256, byte_size, media_type, created_at, retrieved_at, retrieved_by)
     VALUES (?, ?, ?, ?, 12, 'text/plain', ?, ?, ?)`,
    `ver-${id}`,
    tenant,
    id,
    sha,
    NOW,
    NOW,
    retrievedBy,
  );
  await run(
    `INSERT INTO knowledge_chunks (id, tenant_id, item_id, version_id, ordinal, heading, text, token_count)
     VALUES (?, ?, ?, ?, 0, 'Notes', 'Quarterly figures for the account.', 8)`,
    `chunk-${id}`,
    tenant,
    id,
    `ver-${id}`,
  );
}

describe('knowledge objects follow the owner and the uploader', () => {
  it('includes an upload whose text does not quote the address when the owner or uploader is that address', async () => {
    await seedStaff('user-ada', EMAIL);
    await seedStaff('user-other', 'other.person@example.test');
    await seedStaff('user-like', LOOKALIKE);
    await run(
      `INSERT INTO knowledge_sources (id, tenant_id, adapter, name, created_at, created_by)
       VALUES ('upload', 'local', 'upload', 'Upload', ?, 'user-other')`,
      NOW,
    );
    await seedPlainItem(
      'item-owned',
      'user-ada',
      'user-other',
      'cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc',
    );
    await seedPlainItem(
      'item-uploaded',
      'user-other',
      'user-ada',
      'dddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddd',
    );
    await seedPlainItem(
      'item-stranger',
      'user-other',
      'user-other',
      'eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee',
    );
    await seedPlainItem(
      'item-lookalike',
      'user-like',
      'user-like',
      'ffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff',
    );

    const exported = await privacy.exportFor(db, EMAIL);
    expect(exported.knowledgeObjects.map((item) => item.itemId)).toEqual(['item-owned']);
    expect(JSON.stringify(exported.knowledgeChunks)).not.toContain('Quarterly figures');
    expect(JSON.stringify(exported)).not.toContain(LOOKALIKE);

    const keys = ['item-owned', 'item-uploaded', 'item-stranger', 'item-lookalike'].flatMap(
      (id) => [knowledgeOriginalKey(id), knowledgeTextKey(id)],
    );
    const video = 'videos/V9/versions/VER9/source/clip.mp4';
    const bucket = new FakeBucket([...keys, video]);
    await privacy.erase(db, EMAIL, auditEntry(), eraseScope(bucket));
    expect(bucket.objects.has(knowledgeOriginalKey('item-owned'))).toBe(false);
    expect(bucket.objects.has(knowledgeTextKey('item-owned'))).toBe(false);
    for (const id of ['item-uploaded', 'item-stranger', 'item-lookalike']) {
      expect(bucket.objects.has(knowledgeOriginalKey(id))).toBe(true);
      expect(bucket.objects.has(knowledgeTextKey(id))).toBe(true);
    }
    expect(bucket.objects.has(video)).toBe(true);
  });

  it('erases only what the subject owns in the requested tenant', async () => {
    await seedStaff('user-ada', EMAIL);
    await seedStaff('user-other', 'other.person@example.test');
    await run(
      `INSERT INTO knowledge_sources (id, tenant_id, adapter, name, created_at, created_by)
       VALUES ('upload', 'local', 'upload', 'Upload', ?, 'user-other')`,
      NOW,
    );
    await seedPlainItem(
      'item-other-owned',
      'user-ada',
      'user-other',
      '1111111111111111111111111111111111111111111111111111111111111111',
      'other',
    );
    await seedPlainItem(
      'item-other-uploaded',
      'user-other',
      'user-ada',
      '2222222222222222222222222222222222222222222222222222222222222222',
      'other',
    );
    await seedPlainItem(
      'item-local',
      'user-other',
      'user-other',
      '3333333333333333333333333333333333333333333333333333333333333333',
    );
    await run(
      `UPDATE knowledge_chunks SET text = ? WHERE id = 'chunk-item-local'`,
      `Quoted ${EMAIL} in local`,
    );

    const owned = knowledgeOriginalKey('item-other-owned');
    const uploaded = knowledgeOriginalKey('item-other-uploaded');
    const local = knowledgeOriginalKey('item-local');
    const bucket = new FakeBucket([owned, uploaded, local]);
    await privacy.erase(db, EMAIL, auditEntry(), {
      ...eraseScope(),
      tenantId: 'other',
      objects: bucket,
    });

    expect(bucket.objects.has(owned)).toBe(false);
    expect(bucket.objects.has(uploaded)).toBe(true);
    expect(bucket.objects.has(local)).toBe(true);
    expect(
      await one<{ text: string }>(
        'SELECT text FROM knowledge_chunks WHERE id = ?',
        'chunk-item-local',
      ),
    ).toEqual({ text: `Quoted ${EMAIL} in local` });
    expect(
      await one<{ text: string }>(
        'SELECT text FROM knowledge_chunks WHERE id = ?',
        'chunk-item-other-owned',
      ),
    ).toEqual({ text: 'Quarterly figures for the account.' });
  });
});

describe('DSAR procedure', () => {
  it('says erase deletes the knowledge objects tied to the address and no others', () => {
    expect(dsarDoc).toMatch(/knowledge\/local\/<itemId>\/original/);
    expect(dsarDoc).toMatch(/knowledge\/local\/<itemId>\/text\.md/);
    expect(dsarDoc).toMatch(/does not delete video files/);
    expect(dsarDoc).not.toMatch(/no bucket/);
  });

  it('says a file someone else owns is kept when the text quotes the address', () => {
    expect(dsarDoc).toMatch(/A file someone else owns is kept/);
    expect(dsarDoc).toMatch(/The quote is redacted/);
  });

  it('records that D1 lower() folds only the ASCII letters A-Z', () => {
    expect(dsarDoc).toMatch(/D1 `lower\(\)` is not used to decide a match/);
  });

  it('deletes an object only when the subject owns it in the requested tenant', () => {
    expect(dsarDoc).toMatch(/Only an uploaded item the subject owns/);
    expect(privacySrc).toMatch(/does not make it this person's object/);
  });

  it('drops access_scopes, scope_decisions and scope_reviews for the staff user and leaves the other person', async () => {
    await seedStaff(STAFF_ID, 'lea.staff@example.test');
    await seedStaff(OTHER_STAFF, 'kim.staff@example.test');
    for (const id of [STAFF_ID, OTHER_STAFF]) {
      await run(
        `INSERT INTO sessions (id_hash, user_id, created_at, last_seen_at, expires_at) VALUES (?, ?, ?, ?, ?)`,
        `sess-${id}`,
        id,
        NOW,
        NOW,
        NOW + 1000,
      );
      await run(
        `INSERT INTO notifications (id, user_id, kind, payload, created_at) VALUES (?, ?, 'video_ready', '{}', ?)`,
        `note-${id}`,
        id,
        NOW,
      );
      await run(
        `INSERT INTO otp_challenges (id, purpose, email, code_hash, expires_at, created_at) VALUES (?, 'staff', ?, 'hash', ?, ?)`,
        `otp-${id}`,
        id === STAFF_ID ? 'lea.staff@example.test' : 'kim.staff@example.test',
        NOW + 1000,
        NOW,
      );
      await run(
        `INSERT INTO access_scopes (user_id, regions, director, computed_at, expires_at) VALUES (?, '[]', 0, ?, ?)`,
        id,
        NOW,
        NOW + 1000,
      );
      await run(
        `INSERT INTO scope_decisions (id, user_id, inputs, mapping_version, result, reason, computed_at)
         VALUES (?, ?, '{}', 1, '{}', 'missing:location', ?)`,
        `decision-${id}`,
        id,
        NOW,
      );
      await run(
        `INSERT INTO scope_reviews (id, user_id, reason, status, created_at) VALUES (?, ?, 'missing:location', 'open', ?)`,
        `review-${id}`,
        id,
        NOW,
      );
    }
    await run(
      `UPDATE scope_reviews SET resolved_by = ?, status = 'resolved', resolved_at = ? WHERE id = ?`,
      STAFF_ID,
      NOW,
      `review-${OTHER_STAFF}`,
    );

    await env.DB.batch(
      staffEraseStatements(STAFF_ID).map((statement) => env.DB.prepare(statement)),
    );

    expect(await all('SELECT user_id AS userId FROM access_scopes ORDER BY user_id')).toEqual([
      { userId: OTHER_STAFF },
    ]);
    expect(await all('SELECT id FROM scope_decisions ORDER BY id')).toEqual([
      { id: `decision-${OTHER_STAFF}` },
    ]);
    expect(await all('SELECT id FROM scope_reviews ORDER BY id')).toEqual([
      { id: `review-${OTHER_STAFF}` },
    ]);
    expect(await all('SELECT id_hash AS idHash FROM sessions ORDER BY id_hash')).toEqual([
      { idHash: `sess-${OTHER_STAFF}` },
    ]);
    expect(
      await one<{ email: string; name: string | null }>(
        'SELECT email, name FROM users WHERE id = ?',
        STAFF_ID,
      ),
    ).toEqual({ email: `erased-${STAFF_ID}@erased.invalid`, name: null });
    expect(
      await one<{ email: string }>('SELECT email FROM users WHERE id = ?', OTHER_STAFF),
    ).toEqual({ email: 'kim.staff@example.test' });
    expect(await all('SELECT id FROM otp_challenges')).toEqual([{ id: `otp-${OTHER_STAFF}` }]);
  });

  it('documents the staff erasure as one D1 batch, because D1 rejects BEGIN', () => {
    expect(dsarDoc).toMatch(/one D1 batch/);
    expect(dsarDoc).toMatch(/D1 rejects `BEGIN`/);
    expect(dsarDoc).toMatch(/rolls every statement back/);
    const fence = staffEraseFence();
    expect(fence.includes('BEGIN')).toBe(false);
    expect(fence.includes('UPDATE users')).toBe(true);
  });

  it('rolls the staff erasure back when a later statement fails', async () => {
    await seedStaff(STAFF_ID, 'lea.staff@example.test');
    await run(
      `INSERT INTO sessions (id_hash, user_id, created_at, last_seen_at, expires_at) VALUES (?, ?, ?, ?, ?)`,
      `sess-${STAFF_ID}`,
      STAFF_ID,
      NOW,
      NOW,
      NOW + 1000,
    );
    await expect(
      env.DB.batch([
        ...staffEraseStatements(STAFF_ID).map((statement) => env.DB.prepare(statement)),
        env.DB.prepare('DELETE FROM no_such_table'),
      ]),
    ).rejects.toThrow();
    expect(await one<{ email: string }>('SELECT email FROM users WHERE id = ?', STAFF_ID)).toEqual({
      email: 'lea.staff@example.test',
    });
    expect(await all('SELECT id_hash AS idHash FROM sessions')).toEqual([
      { idHash: `sess-${STAFF_ID}` },
    ]);
  });
});

function staffEraseFence(): string {
  const fence = [...dsarDoc.matchAll(/```sql\n([\s\S]*?)```/g)]
    .map((match) => match[1] ?? '')
    .find((sql) => sql.includes('UPDATE users'));
  expect(fence).toBeTruthy();
  return fence ?? '';
}

function staffEraseStatements(userId: string): string[] {
  return staffEraseFence()
    .replaceAll("'<user id>'", `'${userId}'`)
    .split(';')
    .map((part: string) => part.trim())
    .filter((part: string) => part !== '');
}

const FAR = 'OTHER-PERSON-DATA';
/** Spaces, so the address stays a whole address and the third-party token sits outside a 32-character window. */
const FILLER = ' '.repeat(80);

describe('export returns excerpts around the address', () => {
  it('does not return the rest of a third-party share or chunk, and the procedure states the window', async () => {
    await seedStaff('user-staff', 'staff@example.test');
    const long = `${FAR} ${FILLER}${EMAIL}${FILLER} ${FAR}`;
    await seedShare('S1', 'user-staff', long, long);
    await seedViewer('VW1', 'S1', EMAIL);
    await run(
      `INSERT INTO knowledge_sources (id, tenant_id, adapter, name, created_at, created_by)
       VALUES ('upload', 'local', 'upload', 'Upload', ?, 'user-staff')`,
      NOW,
    );
    await run(
      `INSERT INTO source_items (
         id, tenant_id, source_id, adapter, kind, label, confidentiality, client, locator, title, author,
         retrieved_at, retrieved_by, owner_user_id, content_sha256, rights, created_at, updated_at
       ) VALUES (
         'item-long', 'local', 'upload', 'upload', 'proposal', 'sales_knowledge', 'internal', ?,
         '{"adapter":"upload","filename":"note.txt","mediaType":"text/plain","byteSize":12}',
         ?, 'Pat', ?, 'user-staff', 'user-staff', ?, ?, ?, ?
       )`,
      long,
      long,
      NOW,
      'abababababababababababababababababababababababababababababababab',
      RIGHTS,
      NOW,
      NOW,
    );
    await run(
      `INSERT INTO item_versions (id, tenant_id, item_id, content_sha256, byte_size, media_type, created_at, retrieved_at, retrieved_by)
       VALUES ('ver-long', 'local', 'item-long', ?, 12, 'text/plain', ?, ?, 'user-staff')`,
      'abababababababababababababababababababababababababababababababab',
      NOW,
      NOW,
    );
    await run(
      `INSERT INTO knowledge_chunks (id, tenant_id, item_id, version_id, ordinal, heading, text, token_count)
       VALUES ('chunk-long', 'local', 'item-long', 'ver-long', 0, ?, ?, 8)`,
      long,
      long,
    );

    const data = await privacy.exportFor(db, EMAIL);
    const quoted = JSON.stringify({
      shareTexts: data.shareTexts,
      knowledgeChunks: data.knowledgeChunks,
      sourceFields: data.sourceFields,
      viewers: data.viewers,
      shareRecipients: data.shareRecipients,
    });
    expect(quoted).not.toContain(FAR);
    expect(quoted).toContain(EMAIL);
    expect(data.shareTexts[0]?.message?.startsWith('…')).toBe(true);
    expect(data.knowledgeChunks[0]?.text?.startsWith('…')).toBe(true);
    expect(dsarDoc).toContain('32 characters on either side');
    expect(dsarDoc).not.toContain('any stored text that quotes it');
  });
});

describe('cheap stored names are covered, transcripts are not', () => {
  it('redacts a filename, source file name, video title, customer name and version source name', async () => {
    await seedStaff('user-staff', 'staff@example.test');
    await run(
      `INSERT INTO videos (id, title, status, created_at, updated_at) VALUES (?, ?, 'published', ?, ?)`,
      'V-cheap',
      `Demo for ${EMAIL}`,
      NOW,
      NOW,
    );
    await run(
      `INSERT INTO video_versions (id, video_id, number, status, source_name, created_at)
       VALUES ('VER-cheap', 'V-cheap', 1, 'ready', ?, ?)`,
      `raw ${EMAIL} cut`,
      NOW,
    );
    await run(
      `INSERT INTO video_analysis (version_id, transcript, created_at) VALUES ('VER-cheap', ?, ?)`,
      JSON.stringify([{ startMs: 0, endMs: 1, text: `Spoken ${EMAIL}` }]),
      NOW,
    );
    await run(
      `INSERT INTO uploads (id, kind, key, filename, created_at) VALUES ('U-cheap', 'video', 'videos/V-cheap/source', ?, ?)`,
      `report ${EMAIL} notes`,
      NOW,
    );
    await run(
      `INSERT INTO source_files (id, video_id, key, name, size, created_at) VALUES ('SF-cheap', 'V-cheap', 'sources/V-cheap/a', ?, 4, ?)`,
      `pack ${EMAIL} files`,
      NOW,
    );
    await run(
      `INSERT INTO customers (id, name, aliases, created_at) VALUES ('C-cheap', ?, '[]', ?)`,
      `${EMAIL} Ltd`,
      NOW,
    );
    await run(
      `INSERT INTO uploads (id, kind, key, filename, created_at) VALUES ('U-like', 'video', 'videos/like', ?, ?)`,
      `report ${LOOKALIKE} notes`,
      NOW,
    );

    await privacy.erase(db, EMAIL, auditEntry(), eraseScope());

    expect(
      await one<{ filename: string }>('SELECT filename FROM uploads WHERE id = ?', 'U-cheap'),
    ).toEqual({
      filename: 'report erased notes',
    });
    expect(
      await one<{ filename: string }>('SELECT filename FROM uploads WHERE id = ?', 'U-like'),
    ).toEqual({
      filename: `report ${LOOKALIKE} notes`,
    });
    expect(
      await one<{ name: string }>('SELECT name FROM source_files WHERE id = ?', 'SF-cheap'),
    ).toEqual({
      name: 'pack erased files',
    });
    expect(
      await one<{ title: string }>('SELECT title FROM videos WHERE id = ?', 'V-cheap'),
    ).toEqual({
      title: 'Demo for erased',
    });
    expect(
      await one<{ name: string }>('SELECT name FROM customers WHERE id = ?', 'C-cheap'),
    ).toEqual({
      name: 'erased Ltd',
    });
    expect(
      await one<{ source_name: string }>(
        'SELECT source_name FROM video_versions WHERE id = ?',
        'VER-cheap',
      ),
    ).toEqual({ source_name: 'raw erased cut' });
    expect(
      await one<{ transcript: string }>(
        'SELECT transcript FROM video_analysis WHERE version_id = ?',
        'VER-cheap',
      ),
    ).toEqual({
      transcript: JSON.stringify([{ startMs: 0, endMs: 1, text: `Spoken ${EMAIL}` }]),
    });
  });
});

const ERASE_JOB_KEEP_MS = 24 * 60 * 60 * 1000;

describe('erase job key is not a plain hash, and finished jobs age out', () => {
  it('stores an HMAC of the address, not sha256(email), and the same address finds the open job', async () => {
    await seedQuoted();
    await env.DB.exec(
      `CREATE TRIGGER fail_privacy_viewer BEFORE UPDATE ON viewers BEGIN SELECT RAISE(ABORT, 'viewer down'); END`,
    );
    await expect(privacy.erase(db, EMAIL, auditEntry(), eraseScope())).rejects.toThrow(
      /viewer down/,
    );

    const stored = await one<{ emailSha256: string }>(
      'SELECT email_sha256 AS emailSha256 FROM privacy_erase_jobs',
    );
    const plain = await sha256Hex(EMAIL);
    const rawPepper = await hmacSha256Hex(ERASE_PEPPER, `privacy.erase:${EMAIL}`);
    const keyed = await privacy.eraseJobKey(ERASE_PEPPER, EMAIL, ERASE_TENANT);
    expect(stored?.emailSha256).not.toBe(plain);
    expect(stored?.emailSha256).not.toBe(rawPepper);
    expect(stored?.emailSha256).toBe(keyed);

    await env.DB.exec('DROP TRIGGER IF EXISTS fail_privacy_viewer');
    await privacy.erase(db, 'Ada.Viewer@Example.Test', auditEntry(), eraseScope());
    const rows = await all<{ emailSha256: string; status: string; attempts: number }>(
      'SELECT email_sha256 AS emailSha256, status, attempts FROM privacy_erase_jobs',
    );
    expect(rows).toEqual([{ emailSha256: keyed, status: 'complete', attempts: 2 }]);
  });

  it('derives the job key from an HKDF subkey and compares it in constant time', async () => {
    await seedQuoted();
    await privacy.erase(db, EMAIL, auditEntry(), eraseScope());
    const stored = await one<{ emailSha256: string }>(
      'SELECT email_sha256 AS emailSha256 FROM privacy_erase_jobs',
    );
    const plain = await sha256Hex(EMAIL);
    const rawPepper = await hmacSha256Hex(ERASE_PEPPER, `privacy.erase:${EMAIL}`);
    expect(stored?.emailSha256).not.toBe(plain);
    expect(stored?.emailSha256).not.toBe(rawPepper);
    expect(stored?.emailSha256).toBe(await privacy.eraseJobKey(ERASE_PEPPER, EMAIL, ERASE_TENANT));
    expect(privacySrc).toContain('constantTimeEqual');
    expect(privacySrc).not.toMatch(/eq\(privacyEraseJobs\.emailSha256/);
    expect(deployDoc).toContain('lowercased and normalised before the HMAC');
  });

  it('drops finished erase jobs older than 24 hours and keeps newer and open ones', async () => {
    const now = NOW;
    const insert = (hash: string, status: 'open' | 'complete', completedAt: number | null) =>
      run(
        `INSERT INTO privacy_erase_jobs (tenant_id, actor_id, email_sha256, status, r2_keys, vector_ids, viewers, attempts, started_at, completed_at)
         VALUES ('local', 'user-staff', ?, ?, '[]', '[]', 0, 1, ?, ?)`,
        hash,
        status,
        now - ERASE_JOB_KEEP_MS - 5_000,
        completedAt,
      );
    await insert('job-old', 'complete', now - ERASE_JOB_KEEP_MS - 1);
    await insert('job-new', 'complete', now - 1_000);
    await insert('job-open', 'open', null);

    await privacy.purgeFinishedEraseJobs(db, now);

    expect(
      (
        await all<{ emailSha256: string }>(
          'SELECT email_sha256 AS emailSha256 FROM privacy_erase_jobs ORDER BY email_sha256',
        )
      ).map((row) => row.emailSha256),
    ).toEqual(['job-new', 'job-open']);
    expect(dsarDoc).toMatch(/finished job is kept for 24 hours/);
  });

  it('deletes a job at exactly 24 hours, then a second purge deletes the one that has just reached it', async () => {
    const now = NOW;
    const insert = (
      hash: string,
      status: 'open' | 'complete',
      startedAt: number,
      completedAt: number | null,
    ) =>
      run(
        `INSERT INTO privacy_erase_jobs (tenant_id, actor_id, email_sha256, status, r2_keys, vector_ids, viewers, attempts, started_at, completed_at)
         VALUES ('local', 'user-staff', ?, ?, '[]', '[]', 0, 1, ?, ?)`,
        hash,
        status,
        startedAt,
        completedAt,
      );
    await insert('exact', 'complete', now - ERASE_JOB_KEEP_MS, now - ERASE_JOB_KEEP_MS);
    await insert(
      'just-inside',
      'complete',
      now - ERASE_JOB_KEEP_MS + 1,
      now - ERASE_JOB_KEEP_MS + 1,
    );
    await insert('young', 'complete', now - 1_000, now - 1_000);
    await insert('open-young', 'open', now - 1_000, null);
    await insert('open-old', 'open', now - 7 * ERASE_JOB_KEEP_MS - 1, null);
    await insert('orphan', 'complete', now - 7 * ERASE_JOB_KEEP_MS - 1, null);

    await privacy.purgeFinishedEraseJobs(db, now);
    const afterFirst = (
      await all<{ emailSha256: string }>(
        'SELECT email_sha256 AS emailSha256 FROM privacy_erase_jobs ORDER BY email_sha256',
      )
    ).map((row) => row.emailSha256);
    expect(afterFirst).toEqual(['just-inside', 'open-young', 'young']);

    await privacy.purgeFinishedEraseJobs(db, now + 1);
    const afterSecond = (
      await all<{ emailSha256: string }>(
        'SELECT email_sha256 AS emailSha256 FROM privacy_erase_jobs ORDER BY email_sha256',
      )
    ).map((row) => row.emailSha256);
    expect(afterSecond).toEqual(['open-young', 'young']);
    expect(dsarDoc).toMatch(/open erase job is kept for 7 days/);
  });

  it('purges a later tenant when an earlier tenant delete aborts', async () => {
    const now = NOW;
    const insert = (tenant: string, hash: string, completedAt: number) =>
      run(
        `INSERT INTO privacy_erase_jobs (tenant_id, actor_id, email_sha256, status, r2_keys, vector_ids, viewers, attempts, started_at, completed_at)
         VALUES (?, 'user-staff', ?, 'complete', '[]', '[]', 0, 1, ?, ?)`,
        tenant,
        hash,
        completedAt,
        completedAt,
      );
    await insert('tenant-a', 'old-a', now - ERASE_JOB_KEEP_MS - 1);
    await insert('tenant-b', 'old-b', now - ERASE_JOB_KEEP_MS - 1);
    await insert('tenant-b', 'young-b', now - 1_000);
    await env.DB.exec(
      `CREATE TRIGGER fail_purge_a BEFORE DELETE ON privacy_erase_jobs WHEN OLD.tenant_id = 'tenant-a' BEGIN SELECT RAISE(ABORT, 'purge down'); END`,
    );

    await expect(privacy.purgeFinishedEraseJobs(db, now)).resolves.toBeUndefined();
    expect(
      (
        await all<{ emailSha256: string }>(
          'SELECT email_sha256 AS emailSha256 FROM privacy_erase_jobs ORDER BY email_sha256',
        )
      ).map((row) => row.emailSha256),
    ).toEqual(['old-a', 'young-b']);
  });
});

describe('identity fold', () => {
  it('matches a dotted capital I, a sharp S, a fullwidth letter, and ASCII', async () => {
    await seedStaff('user-staff', 'staff@example.test');
    await seedShare('S-i', 'user-staff', 'I', 'note');
    await seedShare('S-ss', 'user-staff', 'SS', 'note');
    await seedShare('S-fw', 'user-staff', 'FW', 'note');
    await seedShare('S-ascii', 'user-staff', `Notes for ${EMAIL}`, 'note');
    await seedViewer('VW-i', 'S-i', 'İ@example.test');
    await seedViewer('VW-ss', 'S-ss', 'ẞ@example.test');
    await seedViewer('VW-fw', 'S-fw', 'Ａ@example.test');
    await seedViewer('VW-ascii', 'S-ascii', EMAIL);

    expect(
      (await privacy.exportFor(db, 'i\u0307@example.test')).viewers.map((row) => row.id),
    ).toEqual(['VW-i']);
    expect((await privacy.exportFor(db, 'ss@example.test')).viewers.map((row) => row.id)).toEqual([
      'VW-ss',
    ]);
    expect((await privacy.exportFor(db, 'ａ@example.test')).viewers.map((row) => row.id)).toEqual([
      'VW-fw',
    ]);
    expect(
      (await privacy.exportFor(db, 'Ada.Viewer@Example.Test')).viewers.map((row) => row.id),
    ).toEqual(['VW-ascii']);
  });
});

describe('stored analysis, detections and staff links', () => {
  it('redacts analysis fields and detections, and clears a staff role and resolved_by', async () => {
    await seedStaff('user-staff', 'staff@example.test');
    await seedStaff(STAFF_ID, 'lea.staff@example.test');
    await seedStaff(OTHER_STAFF, 'kim.staff@example.test');
    await run(
      `INSERT INTO videos (id, title, status, created_at, updated_at) VALUES ('V-cov', 'Clip', 'published', ?, ?)`,
      NOW,
      NOW,
    );
    await run(
      `INSERT INTO video_versions (id, video_id, number, status, created_at) VALUES ('VER-cov', 'V-cov', 1, 'ready', ?)`,
      NOW,
    );
    await run(
      `INSERT INTO video_analysis (version_id, transcript, ocr, summary, chapters, suggestions, created_at)
       VALUES ('VER-cov', ?, ?, ?, ?, ?, ?)`,
      JSON.stringify([{ startMs: 0, endMs: 1, text: `Spoken ${EMAIL}` }]),
      JSON.stringify([{ text: `Seen ${EMAIL}` }]),
      `Summary ${EMAIL}`,
      JSON.stringify([{ title: `Chapter ${EMAIL}` }]),
      JSON.stringify({ note: `Suggest ${EMAIL}` }),
      NOW,
    );
    await run(
      `INSERT INTO detections (id, version_id, video_id, text, normalized, source, status)
       VALUES ('DET-cov', 'VER-cov', 'V-cov', ?, ?, 'speech', 'pending')`,
      `Name ${EMAIL}`,
      `name ${EMAIL}`,
    );
    await run(
      `INSERT INTO search_chunks (id, video_id, version_id, kind, text) VALUES ('CH-cov', 'V-cov', 'VER-cov', 'ocr', ?)`,
      `Index ${EMAIL}`,
    );
    await run(
      `INSERT INTO roles (id, name, system, created_at, updated_at) VALUES ('role-cov', 'Custom', 0, ?, ?)`,
      NOW,
      NOW,
    );
    await run(
      `INSERT INTO user_roles (user_id, role_id, granted_at) VALUES (?, 'role-cov', ?)`,
      STAFF_ID,
      NOW,
    );
    await run(
      `INSERT INTO scope_reviews (id, user_id, reason, status, resolved_by, resolved_at, created_at)
       VALUES ('review-other', ?, 'missing:location', 'resolved', ?, ?, ?)`,
      OTHER_STAFF,
      STAFF_ID,
      NOW,
      NOW,
    );

    await privacy.erase(db, EMAIL, auditEntry(), {
      ...eraseScope(),
      search: { async deleteByIds() {} },
    });
    const analysis = await one<{
      transcript: string;
      ocr: string;
      summary: string;
      chapters: string;
      suggestions: string;
    }>(
      'SELECT transcript, ocr, summary, chapters, suggestions FROM video_analysis WHERE version_id = ?',
      'VER-cov',
    );
    expect(analysis?.transcript).toContain(EMAIL);
    expect(analysis?.ocr).not.toContain(EMAIL);
    expect(analysis?.summary).toBe(`Summary erased`);
    expect(analysis?.chapters).not.toContain(EMAIL);
    expect(analysis?.suggestions).not.toContain(EMAIL);
    const detection = await one<{ text: string; normalized: string }>(
      'SELECT text, normalized FROM detections WHERE id = ?',
      'DET-cov',
    );
    expect(detection).toEqual({ text: 'Name erased', normalized: 'name erased' });
    const fts = await one<{ n: number }>(
      `SELECT count(*) AS n FROM search_fts WHERE search_fts MATCH ?`,
      `"${EMAIL}"`,
    );
    expect(fts?.n).toBe(0);

    await env.DB.batch(
      staffEraseStatements(STAFF_ID).map((statement) => env.DB.prepare(statement)),
    );
    expect(await all('SELECT user_id AS userId FROM user_roles')).toEqual([]);
    expect(
      await one<{ resolved_by: string | null }>(
        'SELECT resolved_by FROM scope_reviews WHERE id = ?',
        'review-other',
      ),
    ).toEqual({ resolved_by: null });
  });
});

describe('address case', () => {
  it('matches the lowercased address in a viewer row and in stored text', async () => {
    await seedStaff('user-staff', 'staff@example.test');
    await seedShare('S1', 'user-staff', `Notes for ${EMAIL}`, 'A note');
    await seedViewer('VW1', 'S1', EMAIL);
    const data = await privacy.exportFor(db, 'Ada.Viewer@Example.Test');
    expect(data.viewers.map((row) => row.id)).toEqual(['VW1']);
    expect(data.shareTexts.map((row) => row.id)).toEqual(['S1']);
    expect(dsarDoc).toMatch(/full case fold/);
  });
});
