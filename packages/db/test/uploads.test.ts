import { env } from 'cloudflare:test';
import { beforeEach, describe, expect, it } from 'vitest';
import { newId } from '@vision/core';
import {
  createDb,
  isUniqueViolation,
  recordAudit,
  sourceFiles,
  uploads,
  users,
  versions,
  videos,
  type Db,
} from '../src/index.js';

const db: Db = createDb(env.DB);

beforeEach(async () => {
  await env.DB.batch(
    ['audit_log', 'source_files', 'uploads', 'video_versions', 'videos', 'sessions', 'users'].map(
      (t) => env.DB.prepare(`DELETE FROM ${t}`),
    ),
  );
});

let clock = 1_700_000_000_000;
const tick = () => (clock += 1000);

async function seedUser() {
  return (
    (await users.findByEmail(db, 'tony@mantu.com')) ??
    (await users.create(db, { email: 'tony@mantu.com', role: 'admin', createdAt: tick() }))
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
    expect(
      await uploads.recordPart(db, newId(1), { partNumber: 1, etag: 'e', size: 1 }, now),
    ).toBe(false);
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
});

function script(name: 'TEST_SQL_0012_UP' | 'TEST_SQL_0012_DOWN'): string {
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

describe('0013_pending_upload_abort', () => {
  it('drops upload_aborts and creates it again', async () => {
    const up = (env as unknown as Record<string, string>).TEST_SQL_0013_UP;
    const down = (env as unknown as Record<string, string>).TEST_SQL_0013_DOWN;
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

describe('0012_upload_claim', () => {
  it('drops claimed_at and adds it back', async () => {
    expect(await hasClaimedAt()).toBe(true);
    try {
      await execScript(script('TEST_SQL_0012_DOWN'));
      expect(await hasClaimedAt()).toBe(false);
      await execScript(script('TEST_SQL_0012_UP'));
      expect(await hasClaimedAt()).toBe(true);
    } finally {
      if (!(await hasClaimedAt())) await execScript(script('TEST_SQL_0012_UP'));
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
});
