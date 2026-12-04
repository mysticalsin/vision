import { env } from 'cloudflare:test';
import { eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AnalysisRecord, NewChunk } from '@vision/core';
import { createDb, createPipelineStore, schema, users, videos, type Db } from '../src/index.js';

const db: Db = createDb(env.DB);
const store = createPipelineStore(db);

const VIDEO = '01JVIDEO0000000000000000AA';
const VERSION = '01JVERSION00000000000000AA';
const NOW = 1_700_000_000_000;
const version = { id: VERSION, videoId: VIDEO };

beforeEach(async () => {
  await env.DB.batch(
    [
      'notifications',
      'detections',
      'search_chunks',
      'video_analysis',
      'customers',
      'ignored_orgs',
      'audit_log',
      'uploads',
      'video_versions',
      'videos',
      'sessions',
      'users',
    ].map((t) => env.DB.prepare(`DELETE FROM ${t}`)),
  );
  await env.DB.prepare(`DELETE FROM taxonomy_terms WHERE id NOT LIKE '01JSEED%'`).run();
});

async function seedVideo(videoStatus?: 'published' | 'archived') {
  const owner = await users.create(db, {
    email: 'owner@mantu.com',
    role: 'member',
    createdAt: NOW,
  });
  await videos.createWithFirstVersion(db, {
    videoId: VIDEO,
    versionId: VERSION,
    title: 'Demo',
    sourceKey: `videos/${VIDEO}/versions/${VERSION}/source/final.mp4`,
    sourceSize: 10,
    sourceName: 'final.mp4',
    createdBy: owner.id,
    at: NOW,
  });
  if (videoStatus) {
    await db.update(schema.videos).set({ status: videoStatus }).where(eq(schema.videos.id, VIDEO));
  }
  return owner;
}

async function claim(run: string) {
  await env.DB.prepare(`UPDATE video_versions SET workflow_id = ? WHERE id = ?`)
    .bind(run, VERSION)
    .run();
}

const row = async <T>(sql: string, ...binds: unknown[]) =>
  env.DB.prepare(sql)
    .bind(...binds)
    .first<T>();
const rows = async <T>(sql: string, ...binds: unknown[]) =>
  (
    await env.DB.prepare(sql)
      .bind(...binds)
      .all<T>()
  ).results;

const analysis: AnalysisRecord = {
  transcript: [{ startMs: 0, endMs: 5000, text: 'Hello ACME' }],
  ocr: [{ atMs: 500, text: 'ACME Logistics', frameKey: 'f/0.jpg', confidence: 0.9 }],
  summary: 'A summary',
  chapters: [{ startMs: 0, title: 'Intro' }],
  suggestions: { title: 'Demo', useCases: ['Finance'], language: 'en' },
  languageDetected: 'en',
};

describe('pipeline store: version and media', () => {
  it('finds a version with its source key and the video status, or null', async () => {
    await seedVideo();
    expect(await store.getVersion(VERSION)).toEqual({
      id: VERSION,
      videoId: VIDEO,
      sourceKey: `videos/${VIDEO}/versions/${VERSION}/source/final.mp4`,
      videoStatus: 'processing',
      status: 'processing',
    });
    expect(await store.getVersion('missing')).toBeNull();
  });

  it('does not clear an error for a run that does not own the version', async () => {
    await seedVideo();
    await env.DB.prepare(
      `UPDATE video_versions SET workflow_id = 'wf-2', error = 'keep' WHERE id = ?`,
    )
      .bind(VERSION)
      .run();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    await expect(store.markProcessing(VERSION, 'wf-1')).resolves.toEqual({
      ok: false,
      reason: 'lost',
    });
    expect(warn).toHaveBeenCalledWith('pipeline.cas_lost', {
      op: 'markProcessing',
      versionId: VERSION,
    });
    expect(await row('SELECT status, error, workflow_id FROM video_versions')).toEqual({
      status: 'processing',
      error: 'keep',
      workflow_id: 'wf-2',
    });
    warn.mockRestore();
  });

  it('records media facts and clears a previous error when processing (re)starts', async () => {
    await seedVideo();
    await claim('wf-1');
    await store.markFailed(VERSION, 'Processing failed', NOW, 'wf-1');
    await store.markProcessing(VERSION, 'wf-1');
    await store.saveMedia(VERSION, {
      durationMs: 10_000,
      width: 854,
      height: 480,
      hlsPrefix: 'p/hls/',
      posterKey: 'p/poster.jpg',
    });
    expect(
      await row(
        'SELECT status, error, duration_ms, width, height, hls_prefix, poster_key FROM video_versions',
      ),
    ).toEqual({
      status: 'processing',
      error: null,
      duration_ms: 10_000,
      width: 854,
      height: 480,
      hls_prefix: 'p/hls/',
      poster_key: 'p/poster.jpg',
    });
  });
});

describe('pipeline store: analysis', () => {
  it('saves and reads the analysis, and a second save replaces the first', async () => {
    await seedVideo();
    await store.saveAnalysis(VERSION, analysis, NOW);
    await store.saveAnalysis(VERSION, { ...analysis, summary: 'Second' }, NOW + 1);

    expect(await rows('SELECT version_id FROM video_analysis')).toHaveLength(1);
    expect(await store.getAnalysis(VERSION)).toEqual({
      transcript: analysis.transcript,
      ocr: analysis.ocr,
      summary: 'Second',
    });
    expect(await row('SELECT language_detected, created_at, chapters FROM video_analysis')).toEqual(
      {
        language_detected: 'en',
        created_at: NOW + 1,
        chapters: JSON.stringify(analysis.chapters),
      },
    );
    expect(await store.getAnalysis('missing')).toBeNull();
  });
});

describe('pipeline store: reference data', () => {
  it('loads active taxonomy names by kind in display order, customers and ignored names', async () => {
    const t = (id: string, kind: string, name: string, position: number, active: number) =>
      env.DB.prepare(
        'INSERT INTO taxonomy_terms (id, kind, name, slug, position, active, created_at) VALUES (?,?,?,?,?,?,?)',
      ).bind(id, kind, name, name.toLowerCase(), position, active, NOW);
    await env.DB.batch([
      t('T1', 'service_line', 'Cloud', 2, 1),
      t('T2', 'service_line', 'Retired', 1, 0),
      t('T3', 'offer', 'Audit', 0, 1),
      t('T4', 'use_case', 'Finance', 0, 1),
      env.DB.prepare('INSERT INTO customers (id, name, aliases, created_at) VALUES (?,?,?,?)').bind(
        'C1',
        'ACME Logistics',
        JSON.stringify(['ACME']),
        NOW,
      ),
      env.DB.prepare(
        'INSERT INTO ignored_orgs (id, name, normalized, created_at) VALUES (?,?,?,?)',
      ).bind('I1', 'Microsoft', 'microsoft', NOW),
    ]);

    expect(await store.loadVocab()).toEqual({
      serviceLines: ['Data & AI', 'Cloud'],
      offers: ['Audit'],
      useCases: ['Finance'],
    });
    expect(await store.loadCustomers()).toEqual([
      { id: 'C1', name: 'ACME Logistics', aliases: ['ACME'] },
    ]);
    expect(await store.loadIgnored()).toEqual(['microsoft']);
  });
});

describe('pipeline store: detections', () => {
  it('replaces the version detections atomically, as pending, keeping the frame key', async () => {
    await seedVideo();
    const make = (n: number) => ({
      text: `Org ${n}`,
      normalized: `org ${n}`,
      matchedCustomerId: null,
      source: n % 2 ? ('screen' as const) : ('speech' as const),
      startMs: n * 1000,
      frameKey: n % 2 ? `f/${n}.jpg` : null,
      confidence: 0.7,
    });
    await store.replaceDetections(
      version,
      Array.from({ length: 12 }, (_, n) => make(n)),
    );
    await store.replaceDetections(version, [make(1), make(2)]);

    const found = await rows<{
      text: string;
      status: string;
      frame_key: string | null;
      video_id: string;
    }>('SELECT text, status, frame_key, video_id FROM detections ORDER BY start_ms');
    expect(found).toEqual([
      { text: 'Org 1', status: 'pending', frame_key: 'f/1.jpg', video_id: VIDEO },
      { text: 'Org 2', status: 'pending', frame_key: null, video_id: VIDEO },
    ]);
    await store.replaceDetections(version, []);
    expect(await rows('SELECT id FROM detections')).toEqual([]);
  });
});

describe('pipeline store: search chunks', () => {
  const chunks = (n: number, word: string): NewChunk[] =>
    Array.from({ length: n }, (_, i) => ({
      id: `${VERSION}:t${i}`,
      kind: 'transcript' as const,
      startMs: i * 60_000,
      endMs: (i + 1) * 60_000,
      text: `${word} segment ${i}`,
    }));
  const ftsHits = async (term: string) =>
    (
      await rows<{ id: string }>(
        `SELECT c.id FROM search_fts f JOIN search_chunks c ON c.rowid = f.rowid WHERE search_fts MATCH ? ORDER BY c.id`,
        term,
      )
    ).length;

  it('replaces the version chunks: no duplicates, the full-text index follows', async () => {
    await seedVideo();
    await store.replaceChunks(version, chunks(25, 'alpha'));
    expect(await ftsHits('alpha')).toBe(25);

    await store.replaceChunks(version, chunks(25, 'alpha'));
    expect(await rows('SELECT id FROM search_chunks')).toHaveLength(25);
    expect(await ftsHits('alpha')).toBe(25);

    await store.replaceChunks(version, [
      ...chunks(3, 'bravo'),
      { id: `${VERSION}:s`, kind: 'summary', startMs: null, endMs: null, text: 'bravo summary' },
    ]);
    expect(await rows('SELECT id FROM search_chunks')).toHaveLength(4);
    expect(await ftsHits('alpha')).toBe(0);
    expect(await ftsHits('bravo')).toBe(4);
    expect(
      await row(
        'SELECT video_id, version_id, kind FROM search_chunks WHERE id = ?',
        `${VERSION}:s`,
      ),
    ).toEqual({
      video_id: VIDEO,
      version_id: VERSION,
      kind: 'summary',
    });
  });

  it('leaves the chunks of another version of the video alone', async () => {
    await seedVideo();
    const other = '01JVERSION00000000000000BB';
    await videos.addVersion(db, {
      videoId: VIDEO,
      versionId: other,
      sourceKey: 'k',
      sourceSize: 1,
      sourceName: 'n',
      createdBy: (await users.findByEmail(db, 'owner@mantu.com'))?.id ?? '',
      at: NOW + 1,
    });
    await store.replaceChunks({ id: other, videoId: VIDEO }, [
      { id: `${other}:s`, kind: 'summary', startMs: null, endMs: null, text: 'old published text' },
    ]);
    await store.replaceChunks(version, chunks(2, 'new'));

    expect(await rows('SELECT id FROM search_chunks WHERE version_id = ?', other)).toHaveLength(1);
    expect(await ftsHits('published')).toBe(1);
  });
});

describe('pipeline store: ready and failed', () => {
  async function seedAdmins() {
    const a1 = await users.create(db, { email: 'a1@mantu.com', role: 'admin', createdAt: NOW });
    const a2 = await users.create(db, { email: 'a2@mantu.com', role: 'admin', createdAt: NOW });
    const off = await users.create(db, { email: 'off@mantu.com', role: 'admin', createdAt: NOW });
    await db.update(schema.users).set({ disabledAt: NOW }).where(eq(schema.users.id, off.id));
    return [a1.id, a2.id].sort();
  }
  const notified = async (kind: string) =>
    rows<{ user_id: string; payload: string }>(
      'SELECT user_id, payload FROM notifications WHERE kind = ? ORDER BY user_id',
      kind,
    );

  it('marks the version and a not-yet-published video needs_review and notifies active admins once', async () => {
    await seedVideo();
    const admins = await seedAdmins();
    await claim('wf-1');
    await store.markProcessing(VERSION, 'wf-1');
    await expect(store.markReady(VERSION, NOW + 5, 'wf-1')).resolves.toEqual({ ok: true });
    await expect(store.markReady(VERSION, NOW + 6, 'wf-1')).resolves.toEqual({ ok: true });

    expect(await row('SELECT status FROM video_versions')).toEqual({ status: 'needs_review' });
    expect(await row('SELECT status FROM videos')).toEqual({ status: 'needs_review' });
    const sent = await notified('version_ready');
    expect(sent.map((n) => n.user_id)).toEqual(admins);
    expect(JSON.parse(sent[0]?.payload ?? '{}')).toEqual({ videoId: VIDEO, versionId: VERSION });
  });

  it.each(['published', 'archived'] as const)(
    'leaves a %s video status alone while its new version goes to review',
    async (status) => {
      await seedVideo(status);
      await seedAdmins();
      await claim('wf-1');
      await store.markReady(VERSION, NOW, 'wf-1');

      expect(await row('SELECT status FROM video_versions')).toEqual({ status: 'needs_review' });
      expect(await row('SELECT status FROM videos')).toEqual({ status });
    },
  );

  it('marks the version failed with the message and notifies admins once', async () => {
    await seedVideo();
    const admins = await seedAdmins();
    await claim('wf-1');
    await store.markFailed(VERSION, 'Processing failed in step analyze', NOW, 'wf-1');
    await store.markFailed(VERSION, 'Processing failed in step analyze', NOW, 'wf-1');

    expect(await row('SELECT status, error FROM video_versions')).toEqual({
      status: 'failed',
      error: 'Processing failed in step analyze',
    });
    expect((await notified('version_failed')).map((n) => n.user_id)).toEqual(admins);
  });

  it.each(['needs_review', 'ready'] as const)(
    'does not fail a %s version (a refused duplicate start must not damage it)',
    async (status) => {
      await seedVideo();
      const admins = await seedAdmins();
      await env.DB.prepare('UPDATE video_versions SET status = ?').bind(status).run();
      await store.markFailed(VERSION, 'Processing failed', NOW);

      expect(await row('SELECT status, error FROM video_versions')).toEqual({
        status,
        error: null,
      });
      expect(admins.length).toBeGreaterThan(0);
      expect(await notified('version_failed')).toEqual([]);
    },
  );

  it('notifies again for a failure after a reprocess (new workflow id), not for a repeat of the same run', async () => {
    await seedVideo();
    const admins = await seedAdmins();
    await claim('wf-0');
    await store.markFailed(VERSION, 'Processing failed', NOW, 'wf-0');
    await env.DB.prepare("UPDATE video_versions SET workflow_id = 'wf-1' WHERE id = ?")
      .bind(VERSION)
      .run();
    await store.markFailed(VERSION, 'Processing failed', NOW, 'wf-1');
    await store.markFailed(VERSION, 'Processing failed', NOW, 'wf-1');
    await env.DB.prepare("UPDATE video_versions SET workflow_id = 'wf-2' WHERE id = ?")
      .bind(VERSION)
      .run();
    await store.markFailed(VERSION, 'Processing failed', NOW, 'wf-2');
    expect(await notified('version_failed')).toHaveLength(admins.length * 3);
  });

  it('does not hand a ready or failed version back to review', async () => {
    await seedVideo();
    await seedAdmins();
    await env.DB.prepare('UPDATE video_versions SET status = ?').bind('ready').run();
    await store.markReady(VERSION, NOW);
    expect(await row('SELECT status FROM video_versions')).toEqual({ status: 'ready' });
    expect(await notified('version_ready')).toEqual([]);

    await env.DB.prepare('UPDATE video_versions SET status = ?').bind('failed').run();
    await store.markReady(VERSION, NOW + 1);
    expect(await row('SELECT status FROM video_versions')).toEqual({ status: 'failed' });
    expect(await notified('version_ready')).toEqual([]);
  });

  it('logs the version id when a ready version cannot be handed to review', async () => {
    await seedVideo();
    await env.DB.prepare('UPDATE video_versions SET status = ?').bind('ready').run();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    await store.markReady(VERSION, NOW);
    expect(warn).toHaveBeenCalledWith(
      'state.illegal',
      expect.objectContaining({ machine: 'version-processing', versionId: VERSION }),
    );
    warn.mockRestore();
  });

  it('ignores an unknown version', async () => {
    await expect(store.markReady('missing', NOW)).resolves.toEqual({
      ok: false,
      reason: 'missing',
    });
    await expect(store.markFailed('missing', 'x', NOW)).resolves.toEqual({
      ok: false,
      reason: 'missing',
    });
  });

  it('does not let a publish that lands between the read and the write be overwritten', async () => {
    await seedVideo();
    await seedAdmins();
    let publish: (() => Promise<void>) | null = null;
    const wrapped = new Proxy(db, {
      get(target, prop, receiver) {
        if (prop === 'batch') {
          return async (statements: unknown[]) => {
            const pending = publish;
            publish = null;
            if (pending) await pending();
            return (target.batch as (queries: unknown[]) => Promise<unknown>).call(
              target,
              statements,
            );
          };
        }
        const value = Reflect.get(target, prop, receiver);
        return typeof value === 'function'
          ? (value as (...args: unknown[]) => unknown).bind(target)
          : value;
      },
    });
    const racing = createPipelineStore(wrapped as Db);
    await claim('wf-1');

    publish = async () => {
      await env.DB.prepare(`UPDATE video_versions SET status = 'ready' WHERE id = ?`)
        .bind(VERSION)
        .run();
      await env.DB.prepare(`UPDATE videos SET status = 'published' WHERE id = ?`).bind(VIDEO).run();
    };
    await racing.markReady(VERSION, NOW, 'wf-1');
    expect(await row<{ status: string }>('SELECT status FROM video_versions')).toEqual({
      status: 'ready',
    });
    expect(await row<{ status: string }>('SELECT status FROM videos')).toEqual({
      status: 'published',
    });
    expect(await notified('version_ready')).toEqual([]);

    await env.DB.prepare(`UPDATE video_versions SET status = 'processing' WHERE id = ?`)
      .bind(VERSION)
      .run();
    publish = async () => {
      await env.DB.prepare(`UPDATE video_versions SET status = 'ready' WHERE id = ?`)
        .bind(VERSION)
        .run();
    };
    await racing.markFailed(VERSION, 'lost the race', NOW + 1, 'wf-1');
    expect(await row<{ status: string }>('SELECT status FROM video_versions')).toEqual({
      status: 'ready',
    });
    expect(await notified('version_failed')).toEqual([]);
  });

  /** Runs `hook` once, immediately before the next `db.batch`, then calls the real batch. */
  function interruptNextBatch(hook: () => Promise<void>): Db {
    let pending: (() => Promise<void>) | null = hook;
    return new Proxy(db, {
      get(target, prop, receiver) {
        if (prop === 'batch') {
          return async (statements: unknown[]) => {
            const run = pending;
            pending = null;
            if (run) await run();
            return (target.batch as (queries: unknown[]) => Promise<unknown>).call(
              target,
              statements,
            );
          };
        }
        const value = Reflect.get(target, prop, receiver);
        return typeof value === 'function'
          ? (value as (...args: unknown[]) => unknown).bind(target)
          : value;
      },
    });
  }

  it('does not move the video to needs_review when the version compare-and-set matches nothing', async () => {
    await seedVideo();
    await seedAdmins();
    await claim('wf-1');
    const racing = createPipelineStore(
      interruptNextBatch(async () => {
        await env.DB.prepare(
          `UPDATE video_versions SET status = 'failed', error = 'lost the race' WHERE id = ?`,
        )
          .bind(VERSION)
          .run();
      }),
    );

    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    await expect(racing.markReady(VERSION, NOW, 'wf-1')).resolves.toEqual({
      ok: false,
      reason: 'lost',
    });
    expect(warn).toHaveBeenCalledWith('pipeline.cas_lost', { op: 'markReady', versionId: VERSION });
    expect(JSON.stringify(warn.mock.calls)).not.toContain('lost the race');
    warn.mockRestore();

    expect(await row('SELECT status, error FROM video_versions')).toEqual({
      status: 'failed',
      error: 'lost the race',
    });
    expect(await row('SELECT status FROM videos')).toEqual({ status: 'processing' });
    expect(await notified('version_ready')).toEqual([]);
  });

  it('does not let a late failure write fail a version whose run id changed', async () => {
    await seedVideo();
    await seedAdmins();
    await env.DB.prepare(`UPDATE video_versions SET workflow_id = 'wf-1' WHERE id = ?`)
      .bind(VERSION)
      .run();
    const racing = createPipelineStore(
      interruptNextBatch(async () => {
        await env.DB.prepare(
          `UPDATE video_versions SET status = 'processing', workflow_id = 'wf-2', error = NULL WHERE id = ?`,
        )
          .bind(VERSION)
          .run();
      }),
    );

    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    await expect(
      racing.markFailed(VERSION, 'stale failure from wf-1', NOW, 'wf-1'),
    ).resolves.toEqual({ ok: false, reason: 'lost' });
    expect(warn).toHaveBeenCalledWith('pipeline.cas_lost', {
      op: 'markFailed',
      versionId: VERSION,
    });
    expect(JSON.stringify(warn.mock.calls)).not.toContain('stale failure');
    warn.mockRestore();

    expect(await row('SELECT status, error, workflow_id FROM video_versions')).toEqual({
      status: 'processing',
      error: null,
      workflow_id: 'wf-2',
    });
    expect(await notified('version_failed')).toEqual([]);
  });

  it('does not let an older run finish an attempt whose workflow id is still null', async () => {
    await seedVideo();
    await seedAdmins();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    await expect(
      store.markFailed(VERSION, 'stale failure from wf-1', NOW, 'wf-1'),
    ).resolves.toEqual({ ok: false, reason: 'lost' });
    expect(warn).toHaveBeenCalledWith('pipeline.cas_lost', {
      op: 'markFailed',
      versionId: VERSION,
    });
    expect(JSON.stringify(warn.mock.calls)).not.toContain('stale failure');
    warn.mockRestore();

    expect(await row('SELECT status, error, workflow_id FROM video_versions')).toEqual({
      status: 'processing',
      error: null,
      workflow_id: null,
    });
    expect(await notified('version_failed')).toEqual([]);
  });

  it('does not let the new run finish first while its workflow id is still null', async () => {
    await seedVideo();
    await seedAdmins();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    await expect(store.markReady(VERSION, NOW, 'wf-2')).resolves.toEqual({
      ok: false,
      reason: 'lost',
    });
    expect(warn).toHaveBeenCalledWith('pipeline.cas_lost', { op: 'markReady', versionId: VERSION });
    warn.mockRestore();

    expect(await row('SELECT status, error, workflow_id FROM video_versions')).toEqual({
      status: 'processing',
      error: null,
      workflow_id: null,
    });
    expect(await row('SELECT status FROM videos')).toEqual({ status: 'processing' });
    expect(await notified('version_ready')).toEqual([]);
  });
});

const RUN = ['wf-1', 'wf-2'] as const;
type AttemptOp = { attempt: 0 | 1; kind: 'start' | 'ready' | 'fail' };

type AttemptState = {
  status: 'processing' | 'needs_review' | 'failed';
  video: 'processing' | 'needs_review';
  workflowId: string | null;
  error: string | null;
};

/** A run may ready or fail the row only when the stored workflow id is that run's id. */
function owns(state: AttemptState, run: string): boolean {
  return state.workflowId === run;
}

/**
 * One attempt starting stores its workflow id in the same statement that sets processing.
 * A start does not replace a different run that is still processing.
 */
function applyModel(state: AttemptState, op: AttemptOp): AttemptState {
  const run = RUN[op.attempt];
  if (op.kind === 'start') {
    if (state.status !== 'processing' && state.status !== 'failed') return state;
    if (state.status === 'processing' && state.workflowId !== null && state.workflowId !== run) {
      return state;
    }
    return { ...state, status: 'processing', error: null, workflowId: run };
  }
  if (op.kind === 'ready') {
    if (state.status !== 'processing' && state.status !== 'needs_review') return state;
    if (!owns(state, run)) return state;
    // The version row does not change when it is already in review with no error, so the video stays.
    if (state.status === 'needs_review' && state.error === null) return state;
    return { ...state, status: 'needs_review', error: null, video: 'needs_review' };
  }
  if (state.status !== 'processing' && state.status !== 'failed') return state;
  if (!owns(state, run)) return state;
  return { ...state, status: 'failed', error: `failed ${run}` };
}

function permutations<T>(items: readonly T[]): T[][] {
  if (items.length === 0) return [[]];
  return items.flatMap((item, index) =>
    permutations([...items.slice(0, index), ...items.slice(index + 1)]).map((rest) => [
      item,
      ...rest,
    ]),
  );
}

describe('pipeline store: two attempts', () => {
  const INITIAL: AttemptState = {
    status: 'processing',
    video: 'processing',
    workflowId: null,
    error: null,
  };
  const OPS: AttemptOp[] = [
    { attempt: 0, kind: 'start' },
    { attempt: 0, kind: 'ready' },
    { attempt: 0, kind: 'fail' },
    { attempt: 1, kind: 'start' },
    { attempt: 1, kind: 'ready' },
    { attempt: 1, kind: 'fail' },
  ];

  async function resetAttempt() {
    await env.DB.prepare(
      `UPDATE video_versions SET status = 'processing', error = NULL, workflow_id = NULL WHERE id = ?`,
    )
      .bind(VERSION)
      .run();
    await env.DB.prepare(`UPDATE videos SET status = 'processing' WHERE id = ?`).bind(VIDEO).run();
  }

  /** Begin this attempt: one update sets processing and stores this run's workflow id. */
  async function start(run: string) {
    await env.DB.prepare(
      `UPDATE video_versions
       SET status = 'processing', error = NULL, workflow_id = ?
       WHERE id = ?
         AND (
           status = 'failed'
           OR (status = 'processing' AND (workflow_id IS NULL OR workflow_id = ?))
         )`,
    )
      .bind(run, VERSION, run)
      .run();
  }

  async function applyActual(op: AttemptOp, at: number) {
    const run = RUN[op.attempt];
    if (op.kind === 'start') await start(run);
    else if (op.kind === 'ready') await store.markReady(VERSION, at, run);
    else await store.markFailed(VERSION, `failed ${run}`, at, run);
  }

  it('keeps a newer attempt processing when the attempt it replaced fails or finishes late', async () => {
    await seedVideo();
    await start('wf-1');
    await store.markFailed(VERSION, 'attempt 1 failed', NOW, 'wf-1');
    await start('wf-2');
    await store.markFailed(VERSION, 'stale', NOW + 1, 'wf-1');
    await store.markReady(VERSION, NOW + 2, 'wf-1');

    expect(await row('SELECT status, error, workflow_id FROM video_versions')).toEqual({
      status: 'processing',
      error: null,
      workflow_id: 'wf-2',
    });
    expect(await row('SELECT status FROM videos')).toEqual({ status: 'processing' });

    await store.markReady(VERSION, NOW + 3, 'wf-2');
    expect(await row('SELECT status, error FROM video_versions')).toEqual({
      status: 'needs_review',
      error: null,
    });
    expect(await row('SELECT status FROM videos')).toEqual({ status: 'needs_review' });
  });

  it('ends in the attempt-consistent state for every interleaving of start, ready and fail', async () => {
    await seedVideo();
    // Most interleavings hit a refused transition. That is the consistent outcome, not a failure.
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      let at = NOW;
      for (const sequence of permutations(OPS)) {
        await resetAttempt();
        let model = INITIAL;
        for (const op of sequence) {
          at += 1;
          model = applyModel(model, op);
          await applyActual(op, at);
        }
        const actual = await row<{
          status: string;
          error: string | null;
          workflow_id: string | null;
          video_status: string;
        }>(
          `SELECT v.status AS status, v.error AS error, v.workflow_id AS workflow_id, d.status AS video_status
           FROM video_versions v JOIN videos d ON d.id = v.video_id WHERE v.id = ?`,
          VERSION,
        );
        const label = sequence.map((op) => `a${op.attempt + 1}:${op.kind}`).join(' ');
        if (
          actual?.status !== model.status ||
          actual?.error !== model.error ||
          actual?.workflow_id !== model.workflowId ||
          actual?.video_status !== model.video
        ) {
          throw new Error(
            `${label}\nactual ${JSON.stringify(actual)}\nmodel ${JSON.stringify({
              status: model.status,
              error: model.error,
              workflow_id: model.workflowId,
              video_status: model.video,
            })}`,
          );
        }
      }
    } finally {
      warn.mockRestore();
    }
  }, 120_000);
});
