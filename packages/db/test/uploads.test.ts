import { env } from 'cloudflare:test';
import { beforeEach, describe, expect, it } from 'vitest';
import { newId } from '@vision/core';
import {
  createDb,
  createRetentionStore,
  isUniqueViolation,
  recordAudit,
  sourceFiles,
  uploadAborts,
  uploads,
  users,
  versions,
  videos,
  type Db,
} from '../src/index.js';

const db: Db = createDb(env.DB);

beforeEach(async () => {
  await env.DB.batch(
    [
      'audit_log',
      'source_files',
      'upload_aborts',
      'uploads',
      'video_versions',
      'videos',
      'sessions',
      'users',
    ].map((t) => env.DB.prepare(`DELETE FROM ${t}`)),
  );
});

let clock = 1_700_000_000_000;
const tick = () => (clock += 1000);

describe('upload claim migration', () => {
  it('is applied as 0025_upload_claim, then 0026_pending_upload_abort', () => {
    const names = (env.TEST_MIGRATIONS as { name: string }[]).map((migration) => migration.name);
    const claim = names.findIndex((name) => name.startsWith('0025_upload_claim'));
    const abort = names.findIndex((name) => name.startsWith('0026_pending_upload_abort'));
    expect(claim).toBeGreaterThanOrEqual(0);
    expect(abort).toBeGreaterThan(claim);
    expect(names.some((name) => name.includes('0007_upload_claim'))).toBe(false);
    expect(names.some((name) => name.includes('0008_pending_upload_abort'))).toBe(false);
  });
});

async function seedUser() {
  return (
    (await users.findByEmail(db, 'sam.staff@example.invalid')) ??
    (await users.create(db, {
      email: 'sam.staff@example.invalid',
      role: 'admin',
      createdAt: tick(),
    }))
  );
}

async function seedUpload(over: Partial<uploads.NewUpload> = {}) {
  const u = await seedUser();
  const id = newId(tick());
  await uploads.create(db, {
    id,
    kind: 'video',
    key: 'videos/V/versions/W/source/a.mp4',
    r2UploadId: 'r2-upload',
    videoId: null,
    filename: 'a.mp4',
    size: 300,
    contentType: 'video/mp4',
    partSize: 100,
    createdBy: u.id,
    createdAt: tick(),
    ...over,
  });
  return { id, userId: u.id };
}

describe('recordAudit', () => {
  it('stores an entry with its metadata', async () => {
    await recordAudit(db, {
      actorType: 'user',
      actorId: 'u1',
      action: 'upload.complete',
      targetType: 'upload',
      targetId: 'x1',
      metadata: { size: 5 },
      ipPrefix: '203.0.113.0/24',
      at: 1234,
    });
    const row = await env.DB.prepare('SELECT * FROM audit_log').first<Record<string, unknown>>();
    expect(row).toMatchObject({
      actor_type: 'user',
      actor_id: 'u1',
      action: 'upload.complete',
      target_type: 'upload',
      target_id: 'x1',
      metadata: '{"size":5}',
      ip_prefix: '203.0.113.0/24',
      created_at: 1234,
    });
    expect(row?.['id']).toMatch(/^[0-9A-HJKMNP-TV-Z]{26}$/);
  });

  it('allows the optional fields to be absent', async () => {
    await recordAudit(db, { actorType: 'system', action: 'retention.run', at: 1 });
    const row = await env.DB.prepare('SELECT * FROM audit_log').first<Record<string, unknown>>();
    expect(row).toMatchObject({ actor_id: null, target_id: null, metadata: null, ip_prefix: null });
  });
});

describe('uploads', () => {
  it('creates and finds an upload with an empty parts list', async () => {
    const { id } = await seedUpload();
    expect(await uploads.findById(db, id)).toMatchObject({
      id,
      kind: 'video',
      r2UploadId: 'r2-upload',
      partSize: 100,
      size: 300,
      parts: [],
      completedAt: null,
    });
    expect(await uploads.findById(db, newId(1))).toBeNull();
  });

  it('records parts, replaces a re-sent part and never loses parallel writes', async () => {
    const { id } = await seedUpload();
    await Promise.all(
      [1, 2, 3, 4, 5, 6].map((n) =>
        uploads.recordPart(db, id, { partNumber: n, etag: `e${n}`, size: 100 }, tick()),
      ),
    );
    await uploads.recordPart(db, id, { partNumber: 3, etag: 'e3b', size: 100 }, tick());
    const parts = (await uploads.findById(db, id))?.parts ?? [];
    expect(parts.map((p) => p.partNumber).sort((a, b) => a - b)).toEqual([1, 2, 3, 4, 5, 6]);
    expect(parts.find((p) => p.partNumber === 3)?.etag).toBe('e3b');
  });

  it('refuses to record a part on a completed or missing upload', async () => {
    const { id } = await seedUpload();
    const now = tick();
    expect(await uploads.recordPart(db, id, { partNumber: 1, etag: 'e', size: 1 }, now)).toBe(true);
    expect(await uploads.claimCompletion(db, id, now)).toBe(true);
    expect(await uploads.recordPart(db, id, { partNumber: 2, etag: 'e', size: 1 }, now)).toBe(
      false,
    );
    expect(await uploads.recordPart(db, newId(1), { partNumber: 1, etag: 'e', size: 1 }, now)).toBe(
      false,
    );
  });

  it('a claim does not mark the upload finished', async () => {
    const { id } = await seedUpload();
    const at = tick();
    expect(await uploads.claimCompletion(db, id, at)).toBe(true);
    const row = await uploads.findById(db, id);
    expect(row?.completedAt).toBeNull();
    expect(row?.claimedAt).toBe(at);
    expect(await uploads.finishCompletion(db, id, at, at + 1)).toBe(true);
    expect((await uploads.findById(db, id))?.completedAt).toBe(at + 1);
  });

  it('lets exactly one caller claim the completion, and releases it again', async () => {
    const { id } = await seedUpload();
    const at = tick();
    const claims = await Promise.all([1, 2, 3].map(() => uploads.claimCompletion(db, id, at)));
    expect(claims.filter(Boolean)).toHaveLength(1);
    expect((await uploads.findById(db, id))?.completedAt).toBeNull();
    expect((await uploads.findById(db, id))?.claimedAt).toBe(at);
    expect(await uploads.releaseCompletion(db, id, at - 1)).toBe(false);
    expect(await uploads.releaseCompletion(db, id, at)).toBe(true);
    expect((await uploads.findById(db, id))?.claimedAt).toBeNull();
    expect(await uploads.claimCompletion(db, id, tick())).toBe(true);
  });

  it('a release of an older claim leaves the newer claim', async () => {
    const { id } = await seedUpload();
    const at = (await uploads.findById(db, id))?.createdAt ?? 0;
    expect(await uploads.claimCompletion(db, id, at)).toBe(true);
    const later = at + 15 * 60 * 1000;
    expect(await uploads.claimCompletion(db, id, later)).toBe(true);
    expect(await uploads.releaseCompletion(db, id, at)).toBe(false);
    expect((await uploads.findById(db, id))?.claimedAt).toBe(later);
  });

  it('deletes only an incomplete upload', async () => {
    const a = await seedUpload();
    const now = tick();
    expect(await uploads.deleteIncomplete(db, a.id, now)).toBe(true);
    expect(await uploads.findById(db, a.id)).toBeNull();
    expect(await uploads.deleteIncomplete(db, a.id, now)).toBe(false);

    const b = await seedUpload({ key: 'k2' });
    const claimed = tick();
    await uploads.claimCompletion(db, b.id, claimed);
    expect(await uploads.deleteIncomplete(db, b.id, claimed)).toBe(false);
    expect(await uploads.findById(db, b.id)).not.toBeNull();
  });

  it('uploads.claimed_incomplete_is_releasable_or_purged', async () => {
    const { id } = await seedUpload();
    const at = (await uploads.findById(db, id))?.createdAt ?? 0;
    expect(await uploads.claimCompletion(db, id, at)).toBe(true);
    const claimed = await uploads.findById(db, id);
    expect(claimed?.completedAt).toBeNull();
    const lease = 15 * 60 * 1000;
    const now = at + lease;
    expect(await uploads.claimCompletion(db, id, now)).toBe(true);
    const held = await createRetentionStore(db).listAbandonedUploads(now + 1, now, 10);
    expect(held.map((item) => item.id)).not.toContain(id);
    const later = now + lease;
    const listed = await createRetentionStore(db).listAbandonedUploads(later + 1, later, 10);
    expect(listed.map((item) => item.id)).toContain(id);
    const claimedAt = (await uploads.findById(db, id))?.claimedAt;
    expect(await uploads.finishCompletion(db, id, claimedAt ?? 0, later)).toBe(true);
    const finished = await createRetentionStore(db).listAbandonedUploads(later + 1, later, 10);
    expect(finished.map((item) => item.id)).not.toContain(id);
  });

  it('deleteAbandonedUploads skips a row claimed after it was listed', async () => {
    const { id } = await seedUpload();
    const createdAt = (await uploads.findById(db, id))?.createdAt ?? 0;
    const store = createRetentionStore(db);
    const before = createdAt + 1;
    const listed = await store.listAbandonedUploads(before, before, 10);
    expect(listed.map((item) => item.id)).toContain(id);
    const claimedAt = before + 15 * 60 * 1000;
    expect(await uploads.claimCompletion(db, id, claimedAt)).toBe(true);
    expect(
      await store.deleteAbandonedUploads(
        listed.map((item) => item.id),
        claimedAt,
      ),
    ).toEqual([]);
    expect(await uploads.findById(db, id)).not.toBeNull();

    const openAt = claimedAt - 8 * 24 * 60 * 60 * 1000;
    const { id: openId } = await seedUpload({ key: 'open-abandoned', createdAt: openAt });
    expect(await store.deleteAbandonedUploads([openId], claimedAt)).toEqual([openId]);
    expect(await uploads.findById(db, openId)).toBeNull();

    const { id: expiredId } = await seedUpload({ key: 'expired-claim', createdAt: openAt });
    const expiredClaim = claimedAt - 16 * 60 * 1000;
    expect(await uploads.claimCompletion(db, expiredId, expiredClaim)).toBe(true);
    expect(await store.deleteAbandonedUploads([expiredId], claimedAt)).toEqual([expiredId]);
    expect(await uploads.findById(db, expiredId)).toBeNull();
  });
});

describe('videos: creating from an upload', () => {
  const base = (userId: string, videoId: string, versionId: string) => ({
    videoId,
    versionId,
    sourceKey: `videos/${videoId}/versions/${versionId}/source/a.mp4`,
    sourceSize: 300,
    sourceName: 'a.mp4',
    createdBy: userId,
    at: tick(),
  });

  it('creates the video and its first version together', async () => {
    const u = await seedUser();
    const videoId = newId(tick());
    const versionId = newId(tick());
    await videos.createWithFirstVersion(db, { ...base(u.id, videoId, versionId), title: 'Talk' });

    expect(await videos.findById(db, videoId)).toMatchObject({
      title: 'Talk',
      status: 'processing',
      section: null,
      ownerUserId: u.id,
      createdBy: u.id,
      currentVersionId: versionId,
      publishedVersionId: null,
    });
    expect(await versions.findById(db, versionId)).toMatchObject({
      videoId,
      number: 1,
      status: 'processing',
      sourceSize: 300,
      sourceName: 'a.mp4',
      workflowId: null,
    });
  });

  it('stores the synthetic flag only when the story is created with it', async () => {
    const u = await seedUser();
    const marked = newId(tick());
    const markedVersion = newId(tick());
    await videos.createWithFirstVersion(db, {
      ...base(u.id, marked, markedVersion),
      title: 'Test story',
      synthetic: true,
    });
    expect(
      (
        await env.DB.prepare('SELECT synthetic FROM videos WHERE id = ?')
          .bind(marked)
          .first<{ synthetic: number }>()
      )?.synthetic,
    ).toBe(1);

    const plain = newId(tick());
    await videos.createWithFirstVersion(db, {
      ...base(u.id, plain, newId(tick())),
      title: 'Real story',
    });
    expect(
      (
        await env.DB.prepare('SELECT synthetic FROM videos WHERE id = ?')
          .bind(plain)
          .first<{ synthetic: number }>()
      )?.synthetic,
    ).toBe(0);
  });

  it('writes nothing when the version cannot be inserted', async () => {
    const u = await seedUser();
    const videoId = newId(tick());
    const versionId = newId(tick());
    await videos.createWithFirstVersion(db, { ...base(u.id, videoId, versionId), title: 'One' });
    const err = await videos
      .createWithFirstVersion(db, {
        ...base(u.id, newId(tick()), versionId), // duplicate version id
        title: 'Two',
      })
      .then(
        () => null,
        (e: unknown) => e,
      );
    expect(isUniqueViolation(err)).toBe(true);
    const { results } = await env.DB.prepare('SELECT title FROM videos').all();
    expect(results.map((r) => r['title'])).toEqual(['One']);
  });

  it('adds the next version without touching status or the published version', async () => {
    const u = await seedUser();
    const videoId = newId(tick());
    const v1 = newId(tick());
    await videos.createWithFirstVersion(db, { ...base(u.id, videoId, v1), title: 'Talk' });
    await env.DB.prepare(
      `UPDATE videos SET status = 'published', published_version_id = ?, published_at = 5 WHERE id = ?`,
    )
      .bind(v1, videoId)
      .run();

    const v2 = newId(tick());
    expect(await videos.addVersion(db, base(u.id, videoId, v2))).toBe(2);
    const v3 = newId(tick());
    expect(await videos.addVersion(db, base(u.id, videoId, v3))).toBe(3);

    expect(await videos.findById(db, videoId)).toMatchObject({
      status: 'published',
      publishedVersionId: v1,
      currentVersionId: v3,
    });
    expect(await versions.findById(db, v3)).toMatchObject({ number: 3, status: 'processing' });
  });
});

describe('versions', () => {
  it('stores the workflow id and can mark a version failed', async () => {
    const u = await seedUser();
    const videoId = newId(tick());
    const versionId = newId(tick());
    await videos.createWithFirstVersion(db, {
      videoId,
      versionId,
      title: 'T',
      sourceKey: 'k',
      sourceSize: 1,
      sourceName: 'a.mp4',
      createdBy: u.id,
      at: tick(),
    });
    await versions.setWorkflowId(db, versionId, 'wf-1');
    expect((await versions.findById(db, versionId))?.workflowId).toBe('wf-1');
    await versions.markFailed(db, versionId, 'could not start');
    expect(await versions.findById(db, versionId)).toMatchObject({
      status: 'failed',
      error: 'could not start',
    });
  });

  it('does not fail a version that is already in review', async () => {
    const u = await seedUser();
    const videoId = newId(tick());
    const versionId = newId(tick());
    await videos.createWithFirstVersion(db, {
      videoId,
      versionId,
      title: 'T',
      sourceKey: 'k',
      sourceSize: 1,
      sourceName: 'a.mp4',
      createdBy: u.id,
      at: tick(),
    });
    await env.DB.prepare('UPDATE video_versions SET status = ? WHERE id = ?')
      .bind('needs_review', versionId)
      .run();
    await versions.markFailed(db, versionId, 'could not start');
    expect(await versions.findById(db, versionId)).toMatchObject({
      status: 'needs_review',
      error: null,
    });
  });

  it('does not replace a workflow id that is already stored', async () => {
    const u = await seedUser();
    const videoId = newId(tick());
    const versionId = newId(tick());
    await videos.createWithFirstVersion(db, {
      videoId,
      versionId,
      title: 'T',
      sourceKey: 'k',
      sourceSize: 1,
      sourceName: 'a.mp4',
      createdBy: u.id,
      at: tick(),
    });
    await versions.setWorkflowId(db, versionId, 'wf-1');
    await versions.setWorkflowId(db, versionId, 'wf-2');
    expect((await versions.findById(db, versionId))?.workflowId).toBe('wf-1');
  });

  it('does not store a workflow id unless the version is processing', async () => {
    const u = await seedUser();
    const videoId = newId(tick());
    const versionId = newId(tick());
    await videos.createWithFirstVersion(db, {
      videoId,
      versionId,
      title: 'T',
      sourceKey: 'k',
      sourceSize: 1,
      sourceName: 'a.mp4',
      createdBy: u.id,
      at: tick(),
    });
    for (const status of ['failed', 'needs_review', 'ready', 'uploading'] as const) {
      await env.DB.prepare(`UPDATE video_versions SET status = ?, workflow_id = NULL WHERE id = ?`)
        .bind(status, versionId)
        .run();
      await versions.setWorkflowId(db, versionId, 'wf-3');
      expect((await versions.findById(db, versionId))?.workflowId, status).toBeNull();
    }
  });

  it('stores a new workflow id after reprocess clears the previous one', async () => {
    const u = await seedUser();
    const videoId = newId(tick());
    const versionId = newId(tick());
    await videos.createWithFirstVersion(db, {
      videoId,
      versionId,
      title: 'T',
      sourceKey: 'k',
      sourceSize: 1,
      sourceName: 'a.mp4',
      createdBy: u.id,
      at: tick(),
    });
    await versions.setWorkflowId(db, versionId, 'wf-1');
    await env.DB.prepare(
      `UPDATE video_versions SET status = 'processing', workflow_id = NULL WHERE id = ?`,
    )
      .bind(versionId)
      .run();
    await versions.setWorkflowId(db, versionId, 'wf-2');
    expect((await versions.findById(db, versionId))?.workflowId).toBe('wf-2');
  });
});

function script(name: 'TEST_SQL_0025_UP' | 'TEST_SQL_0025_DOWN'): string {
  const value = (env as unknown as Record<string, unknown>)[name];
  if (typeof value !== 'string' || value.trim() === '') throw new Error(`missing ${name}`);
  return value;
}

async function execScript(sqlText: string): Promise<void> {
  const parts = sqlText
    .split('--> statement-breakpoint')
    .map((part) =>
      part
        .split('\n')
        .filter((line) => !line.trim().startsWith('--'))
        .join('\n')
        .trim(),
    )
    .filter((part) => part !== '');
  for (const part of parts) await env.DB.exec(part);
}

async function hasClaimedAt(): Promise<boolean> {
  const { results } = await env.DB.prepare('PRAGMA table_info(uploads)').all<{ name: string }>();
  return results.some((row) => row.name === 'claimed_at');
}

describe('0026_pending_upload_abort', () => {
  it('drops upload_aborts and creates it again', async () => {
    const up = (env as unknown as Record<string, string>).TEST_SQL_0026_UP;
    const down = (env as unknown as Record<string, string>).TEST_SQL_0026_DOWN;
    const exists = async () => {
      const row = await env.DB.prepare(
        `SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'upload_aborts'`,
      ).first<{ name: string }>();
      return row?.name === 'upload_aborts';
    };
    expect(await exists()).toBe(true);
    try {
      await execScript(down ?? '');
      expect(await exists()).toBe(false);
      await execScript(up ?? '');
      expect(await exists()).toBe(true);
    } finally {
      if (!(await exists())) await execScript(up ?? '');
    }
  });
});

describe('0025_upload_claim', () => {
  it('drops claimed_at and adds it back', async () => {
    expect(await hasClaimedAt()).toBe(true);
    try {
      await execScript(script('TEST_SQL_0025_DOWN'));
      expect(await hasClaimedAt()).toBe(false);
      await execScript(script('TEST_SQL_0025_UP'));
      expect(await hasClaimedAt()).toBe(true);
    } finally {
      if (!(await hasClaimedAt())) await execScript(script('TEST_SQL_0025_UP'));
    }
  });
});

describe('source files', () => {
  it('creates and finds a source file', async () => {
    const u = await seedUser();
    const videoId = newId(tick());
    await videos.createWithFirstVersion(db, {
      videoId,
      versionId: newId(tick()),
      title: 'T',
      sourceKey: 'k',
      sourceSize: 1,
      sourceName: 'a.mp4',
      createdBy: u.id,
      at: tick(),
    });
    const id = newId(tick());
    await sourceFiles.create(db, {
      id,
      videoId,
      key: `sources/${videoId}/${id}/raw.braw`,
      name: 'raw take.braw',
      size: 99,
      contentType: 'application/octet-stream',
      createdBy: u.id,
      createdAt: tick(),
    });
    expect(await sourceFiles.findById(db, id)).toMatchObject({
      videoId,
      name: 'raw take.braw',
      size: 99,
    });
    expect(await sourceFiles.findById(db, newId(1))).toBeNull();
  });

  it('leases a pending abort once until that claim is released', async () => {
    const now = 5_000_000;
    await uploadAborts.remember(db, {
      id: 'abort-1',
      key: 'videos/v/versions/ver/source/A.mp4',
      r2UploadId: 'up-1',
      createdAt: now,
      attempts: 0,
      ownerId: 'user-1',
    });
    const first = await uploadAborts.lease(db, 10, now);
    expect(first.map((row) => [row.id, row.attempts])).toEqual([['abort-1', 1]]);
    expect(await uploadAborts.lease(db, 10, now)).toEqual([]);
    await uploadAborts.releaseLeased(db, ['abort-1'], now);
    const again = await uploadAborts.lease(db, 10, now);
    expect(again.map((row) => row.attempts)).toEqual([2]);
  });

  it('treats %, _, and \\ in a prefix as literal so a video delete cannot sweep neighbours', async () => {
    const now = 5_000_000;
    const row = (id: string, key: string) => ({
      id,
      key,
      r2UploadId: `up-${id}`,
      createdAt: now,
      attempts: 0,
      ownerId: 'user-1',
    });
    await uploadAborts.rememberMany(db, [
      row('pct', 'videos/abc%/versions/ver/source/A.mp4'),
      row('plain', 'videos/abcdef/versions/ver/source/A.mp4'),
      row('under', 'videos/abc_def/versions/ver/source/A.mp4'),
      row('any', 'videos/abcXdef/versions/ver/source/A.mp4'),
      row('slash', 'videos/abc\\def/versions/ver/source/A.mp4'),
    ]);

    await uploadAborts.forgetByPrefix(db, 'videos/abc%/');
    expect(
      (await env.DB.prepare('SELECT id FROM upload_aborts ORDER BY id').all<{ id: string }>())
        .results,
    ).toEqual([{ id: 'any' }, { id: 'plain' }, { id: 'slash' }, { id: 'under' }]);

    await uploadAborts.forgetByPrefix(db, 'videos/abc_def/');
    expect(
      (await env.DB.prepare('SELECT id FROM upload_aborts ORDER BY id').all<{ id: string }>())
        .results,
    ).toEqual([{ id: 'any' }, { id: 'plain' }, { id: 'slash' }]);

    await uploadAborts.forgetByPrefix(db, 'videos/abc\\def/');
    expect(
      (await env.DB.prepare('SELECT id FROM upload_aborts ORDER BY id').all<{ id: string }>())
        .results,
    ).toEqual([{ id: 'any' }, { id: 'plain' }]);
  });
});
