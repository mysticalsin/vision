import { env } from 'cloudflare:test';
import { eq, sql } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import { CONSENT_POLICY_VERSION, newId, sha256Hex, summarizeViewers } from '@vision/core';
import {
  adminAnalytics,
  adminVideos,
  createDb,
  isForeignKeyViolation,
  isUniqueViolation,
  rooms,
  schema,
  sessions,
  shares,
  stats,
  users,
  videos,
  viewers,
  type Db,
  type VideoStatus,
} from '../src/index.js';

const db: Db = createDb(env.DB);

// Tests share one D1 database; start each from empty tables.
beforeEach(async () => {
  await env.DB.batch(
    [
      'audit_log',
      'view_events',
      'view_stats',
      'viewer_consents',
      'assumption_entries',
      'calculator_opens',
      'champion_briefs',
      'buyer_content_clock',
      'proof_bindings',
      'problem_templates',
      'share_questions',
      'viewers',
      'share_items',
      'shares',
      'video_customers',
      'video_use_cases',
      'search_chunks',
      'video_versions',
      'videos',
      'taxonomy_terms',
      'customers',
      'sessions',
      'users',
    ].map((t) => env.DB.prepare(`DELETE FROM ${t}`)),
  );
});

async function rejection(p: Promise<unknown>): Promise<unknown> {
  try {
    await p;
  } catch (err) {
    return err;
  }
  throw new Error('expected the promise to reject');
}

let clock = 1_700_000_000_000;
const tick = () => (clock += 1000);

/** The denial's erasure row: a hash, the deleted counts, and the time. Never the raw id or the email. */
async function expectErasureAudit(
  viewerId: string,
  email: string,
  at: number,
  counts: { viewEvents: number; viewStats: number },
) {
  const hash = await sha256Hex(viewerId);
  const rows = await db
    .select({
      actorType: schema.auditLog.actorType,
      actorId: schema.auditLog.actorId,
      action: schema.auditLog.action,
      targetType: schema.auditLog.targetType,
      targetId: schema.auditLog.targetId,
      metadata: schema.auditLog.metadata,
      ipPrefix: schema.auditLog.ipPrefix,
      createdAt: schema.auditLog.createdAt,
    })
    .from(schema.auditLog)
    .where(eq(schema.auditLog.action, 'viewer.watch_erasure'));
  expect(rows).toEqual([
    {
      actorType: 'viewer',
      actorId: hash,
      action: 'viewer.watch_erasure',
      targetType: 'viewer',
      targetId: hash,
      metadata: {
        viewerIdHash: hash,
        viewEvents: counts.viewEvents,
        viewStats: counts.viewStats,
      },
      ipPrefix: null,
      createdAt: at,
    },
  ]);
  expect(hash).not.toBe(viewerId);
  expect(JSON.stringify(rows)).not.toContain(email);
}

async function seedUser(email = 'sam.staff@example.invalid') {
  return users.create(db, { email, role: 'admin', createdAt: tick() });
}

async function seedVideo(
  overrides: Partial<typeof schema.videos.$inferInsert> & { status?: VideoStatus } = {},
) {
  const now = tick();
  const row: typeof schema.videos.$inferInsert = {
    id: newId(now),
    title: 'A video',
    status: 'published',
    section: 'anonymised',
    createdAt: now,
    updatedAt: now,
    publishedAt: now,
    ...overrides,
  };
  await db.insert(schema.videos).values(row);
  return row.id;
}

const library = { scope: { kind: 'library' } } as const;

describe('users', () => {
  it('finds a user by email and by id', async () => {
    const u = await seedUser();
    expect(await users.findByEmail(db, 'sam.staff@example.invalid')).toMatchObject({
      id: u.id,
      role: 'admin',
    });
    expect(await users.findById(db, u.id)).toMatchObject({ email: 'sam.staff@example.invalid' });
    expect(await users.findByEmail(db, 'nobody@mantu.com')).toBeNull();
  });

  it('normalizes the email on create and lookup', async () => {
    const u = await users.create(db, {
      email: '  Sam.Staff@Example.INVALID ',
      role: 'member',
      createdAt: tick(),
    });
    expect(u.email).toBe('sam.staff@example.invalid');
    expect((await users.findByEmail(db, 'SAM.STAFF@example.invalid'))?.id).toBe(u.id);
  });

  it('finds staff by the privacy fold so a DSAR of ẞ or İ cannot erase a user row', async () => {
    const sharp = await users.create(db, {
      email: '\u1E9E@example.test',
      role: 'member',
      createdAt: tick(),
    });
    expect(sharp.email).toBe('\u00DF@example.test');
    expect(await users.findByEmail(db, 'ss@example.test')).toBeNull();
    expect((await users.findByFoldedEmail(db, 'ss@example.test'))?.id).toBe(sharp.id);
    expect((await users.findByFoldedEmail(db, '  \u1E9E@EXAMPLE.test  '))?.id).toBe(sharp.id);

    const dotted = await users.create(db, {
      email: '\u0130@example.test',
      role: 'member',
      createdAt: tick(),
    });
    expect((await users.findByFoldedEmail(db, 'i\u0307@example.test'))?.id).toBe(dotted.id);
    expect(await users.findByFoldedEmail(db, 'other@example.test')).toBeNull();
  });

  it('enforces unique users.email', async () => {
    await seedUser('dup@mantu.com');
    const err = await rejection(
      users.create(db, { email: 'dup@mantu.com', role: 'member', createdAt: tick() }),
    );
    expect(isUniqueViolation(err)).toBe(true);
  });
});

describe('sessions', () => {
  it('stores, finds and deletes a session by hash', async () => {
    const u = await seedUser();
    const now = tick();
    await sessions.create(db, {
      idHash: 'hash-1',
      userId: u.id,
      createdAt: now,
      lastSeenAt: now,
      expiresAt: now + 1000,
    });
    expect(await sessions.findByIdHash(db, 'hash-1')).toMatchObject({ userId: u.id });
    await sessions.deleteByIdHash(db, 'hash-1');
    expect(await sessions.findByIdHash(db, 'hash-1')).toBeNull();
  });
});

describe('foreign keys and cascades', () => {
  it('cascades video_customers and video_use_cases when the video is deleted', async () => {
    const videoId = await seedVideo();
    const customerId = newId();
    const termId = newId();
    await db.insert(schema.customers).values({ id: customerId, name: 'Acme', createdAt: tick() });
    await db
      .insert(schema.taxonomyTerms)
      .values({ id: termId, kind: 'use_case', name: 'RCA', slug: 'rca', createdAt: tick() });
    await db.insert(schema.videoCustomers).values({ videoId, customerId });
    await db.insert(schema.videoUseCases).values({ videoId, termId });

    await db.delete(schema.videos).where(eq(schema.videos.id, videoId));

    expect(await db.select().from(schema.videoCustomers)).toEqual([]);
    expect(await db.select().from(schema.videoUseCases)).toEqual([]);
    // The customer itself survives.
    expect(await db.select().from(schema.customers)).toHaveLength(1);
  });

  it('enforces foreign keys', async () => {
    const err = await rejection(
      db.insert(schema.videoCustomers).values({ videoId: newId(), customerId: newId() }),
    );
    expect(isForeignKeyViolation(err)).toBe(true);
  });

  it('cascades shares to items, recipients, viewers and stats', async () => {
    const owner = await seedUser();
    const videoId = await seedVideo();
    const shareId = newId();
    const viewerId = newId();
    await db.insert(schema.shares).values({
      id: shareId,
      tokenHash: 'th',
      createdBy: owner.id,
      createdAt: tick(),
    });
    await db.insert(schema.shareItems).values({ shareId, videoId, position: 0 });
    await db
      .insert(schema.shareRecipients)
      .values({ shareId, email: 'a@client.com', invitedAt: tick() });
    await db.insert(schema.viewers).values({
      id: viewerId,
      shareId,
      email: 'a@client.com',
      domain: 'client.com',
      origin: 'invited',
      firstVerifiedAt: tick(),
      lastSeenAt: tick(),
    });
    await stats.upsertViewStat(
      db,
      { shareId, viewerId, videoId },
      { opens: 1, at: tick() },
      sql`1`,
    );

    await db.delete(schema.shares).where(eq(schema.shares.id, shareId));

    for (const t of [schema.shareItems, schema.shareRecipients, schema.viewers, schema.viewStats]) {
      expect(await db.select().from(t)).toEqual([]);
    }
  });
});

describe('videos.listPublished', () => {
  it('never returns a video whose status is not published', async () => {
    const published = await seedVideo({ title: 'live' });
    for (const status of ['processing', 'needs_review', 'archived', 'deleted'] as const) {
      await seedVideo({ title: status, status, publishedAt: null });
      // A stale published_at on a non-published row must not leak it either.
      await seedVideo({ title: `${status}-stale`, status });
    }
    const { items } = await videos.listPublished(db, library);
    expect(items.map((v) => v.id)).toEqual([published]);
  });

  async function pageAll(limit: number): Promise<string[]> {
    const seen: string[] = [];
    let cursor: videos.VideoCursor | undefined;
    do {
      const page = await videos.listPublished(db, { ...library, limit }, cursor);
      seen.push(...page.items.map((v) => v.id));
      cursor = page.nextCursor ?? undefined;
    } while (cursor);
    return seen;
  }

  it('orders newest first and pages with a cursor without gaps or repeats', async () => {
    const ids: string[] = [];
    for (let i = 0; i < 7; i++) ids.push(await seedVideo({ title: `v${i}` }));
    const expected = [...ids].reverse();
    expect(await pageAll(3)).toEqual(expected);
    expect(await pageAll(1)).toEqual(expected);
  });

  it('breaks published_at ties by id descending when a page boundary splits the tie', async () => {
    const sameMs = 1_800_000_000_000;
    const older = await seedVideo({ publishedAt: sameMs - 1 });
    const tied = [
      await seedVideo({ publishedAt: sameMs }),
      await seedVideo({ publishedAt: sameMs }),
      await seedVideo({ publishedAt: sameMs }),
    ];
    const newer = await seedVideo({ publishedAt: sameMs + 1 });
    const expected = [newer, ...[...tied].sort().reverse(), older];

    // limit 1: every boundary lands inside the tie; limit 2: the tie straddles pages 1 and 2.
    expect(await pageAll(1)).toEqual(expected);
    expect(await pageAll(2)).toEqual(expected);
    expect(await pageAll(3)).toEqual(expected);
  });

  it('filters by section, customer and use case', async () => {
    const named = await seedVideo({ section: 'customers' });
    const anon = await seedVideo({ section: 'anonymised' });
    const customerId = newId();
    const termId = newId();
    await db.insert(schema.customers).values({ id: customerId, name: 'Acme', createdAt: tick() });
    await db
      .insert(schema.taxonomyTerms)
      .values({ id: termId, kind: 'use_case', name: 'RCA', slug: 'rca', createdAt: tick() });
    await db.insert(schema.videoCustomers).values({ videoId: named, customerId });
    await db.insert(schema.videoUseCases).values({ videoId: anon, termId });

    const ids = async (f: Parameters<typeof videos.listPublished>[1]) =>
      (await videos.listPublished(db, f)).items.map((v) => v.id);

    expect(await ids({ ...library, section: 'customers' })).toEqual([named]);
    expect(await ids({ ...library, section: 'anonymised' })).toEqual([anon]);
    expect(await ids({ ...library, customerId })).toEqual([named]);
    expect(await ids({ ...library, useCaseId: termId })).toEqual([anon]);
  });

  it('restricts to an explicit video id scope', async () => {
    const a = await seedVideo();
    await seedVideo();
    const { items } = await videos.listPublished(db, { scope: { kind: 'videos', videoIds: [a] } });
    expect(items.map((v) => v.id)).toEqual([a]);
    const none = await videos.listPublished(db, { scope: { kind: 'videos', videoIds: [] } });
    expect(none.items).toEqual([]);
  });
});

describe('shares.findByTokenHash', () => {
  it('finds a share by its token hash and returns null otherwise', async () => {
    const owner = await seedUser();
    const share = await shares.create(db, {
      tokenHash: 'abc123',
      createdBy: owner.id,
      title: 'Reel',
      expiresAt: null,
      createdAt: tick(),
    });
    expect(await shares.findByTokenHash(db, 'abc123')).toMatchObject({
      id: share.id,
      watermark: true,
      revokedAt: null,
    });
    expect(await shares.findByTokenHash(db, 'nope')).toBeNull();
  });

  it('enforces unique token_hash', async () => {
    const owner = await seedUser();
    const base = { tokenHash: 'same', createdBy: owner.id, expiresAt: null, createdAt: tick() };
    await shares.create(db, base);
    expect(isUniqueViolation(await rejection(shares.create(db, base)))).toBe(true);
  });
});

describe('viewer counts', () => {
  it('excludes a viewer who declined tracking, and still counts everyone else', async () => {
    const owner = await seedUser();
    const share = await shares.create(db, {
      tokenHash: 'count',
      createdBy: owner.id,
      title: 'Reel',
      expiresAt: null,
      createdAt: tick(),
    });
    const declined = CONSENT_POLICY_VERSION;
    const older = 'viewer-analytics-v0';
    async function person(
      email: string,
      receipts: readonly { analytics: boolean; policy: string }[] = [],
    ) {
      const at = tick();
      const id = newId(at);
      await db.insert(schema.viewers).values({
        id,
        shareId: share.id,
        email,
        domain: 'client.com',
        origin: 'invited',
        firstVerifiedAt: at,
        lastSeenAt: at,
      });
      for (const receipt of receipts) {
        const decidedAt = tick();
        await db.insert(schema.viewerConsents).values({
          id: newId(decidedAt),
          viewerId: id,
          analytics: receipt.analytics,
          policyVersion: receipt.policy,
          decidedAt,
        });
      }
    }
    await person('none@client.com');
    await person('no@client.com', [{ analytics: false, policy: declined }]);
    await person('yes@client.com', [{ analytics: true, policy: declined }]);
    await person('old@client.com', [{ analytics: false, policy: older }]);
    await person('changed@client.com', [
      { analytics: false, policy: declined },
      { analytics: true, policy: declined },
    ]);
    await person('revoked@client.com', [
      { analytics: true, policy: declined },
      { analytics: false, policy: declined },
    ]);

    const now = tick();
    const page = await shares.list(db, { limit: 10, now });
    expect(page.items.map((item) => item.viewerCount)).toEqual([4]);
    expect((await shares.totalsOf(db, share.id)).viewers).toBe(4);
    expect((await adminAnalytics.globalAnalytics(db, { since: 0, now })).totals.viewers).toBe(4);
  });

  it('drops a later decline from totals, completion, timeline, list and admin sums', async () => {
    const owner = await seedUser();
    const at = tick();
    const videoId = newId(at);
    const versionId = newId(at);
    await db.insert(schema.videos).values({
      id: videoId,
      title: 'A video',
      status: 'published',
      section: 'anonymised',
      createdAt: at,
      updatedAt: at,
      publishedAt: at,
    });
    await db.insert(schema.videoVersions).values({
      id: versionId,
      videoId,
      number: 1,
      durationMs: 90_000,
      createdAt: at,
    });
    await db
      .update(schema.videos)
      .set({ publishedVersionId: versionId })
      .where(eq(schema.videos.id, videoId));
    const share = await shares.create(db, {
      tokenHash: 'decline-later',
      createdBy: owner.id,
      title: 'Reel',
      expiresAt: null,
      createdAt: at,
    });
    await db.insert(schema.shareItems).values({ shareId: share.id, videoId, position: 0 });
    const declinedId = newId(tick());
    const keptId = newId(tick());
    await db.insert(schema.viewers).values([
      {
        id: declinedId,
        shareId: share.id,
        email: 'no@client.com',
        domain: 'client.com',
        origin: 'forward',
        firstVerifiedAt: at,
        lastSeenAt: at,
      },
      {
        id: keptId,
        shareId: share.id,
        email: 'yes@client.com',
        domain: 'client.com',
        origin: 'invited',
        firstVerifiedAt: at,
        lastSeenAt: at,
      },
    ]);
    const allowAt = tick();
    await db.insert(schema.viewerConsents).values([
      {
        id: newId(allowAt),
        viewerId: declinedId,
        analytics: true,
        policyVersion: CONSENT_POLICY_VERSION,
        decidedAt: allowAt,
      },
      {
        id: newId(allowAt),
        viewerId: keptId,
        analytics: true,
        policyVersion: CONSENT_POLICY_VERSION,
        decidedAt: allowAt,
      },
    ]);
    await db.insert(schema.viewStats).values([
      {
        shareId: share.id,
        viewerId: declinedId,
        videoId,
        opens: 1,
        plays: 1,
        watchedMs: 40_000,
        maxPositionMs: 80_000,
        completed: false,
        lastAt: allowAt,
      },
      {
        shareId: share.id,
        viewerId: keptId,
        videoId,
        opens: 1,
        plays: 2,
        watchedMs: 1_000,
        maxPositionMs: 45_000,
        completed: false,
        lastAt: allowAt,
      },
    ]);
    await db.insert(schema.viewEvents).values([
      {
        id: newId(allowAt),
        shareId: share.id,
        viewerId: declinedId,
        videoId,
        type: 'play',
        positionMs: 80_000,
        watchedMs: 40_000,
        createdAt: allowAt,
      },
      {
        id: newId(allowAt + 1),
        shareId: share.id,
        viewerId: keptId,
        videoId,
        type: 'play',
        positionMs: 45_000,
        watchedMs: 1_000,
        createdAt: allowAt + 1,
      },
    ]);

    await rooms.recordConsent(db, {
      viewerId: declinedId,
      analytics: false,
      policyVersion: CONSENT_POLICY_VERSION,
      at: tick(),
    });

    const totals = await shares.totalsOf(db, share.id);
    expect(totals).toMatchObject({ viewers: 1, forwards: 0, plays: 2, watchedMs: 1_000, opens: 1 });
    expect(await shares.timelineOf(db, share.id, 20)).toEqual([
      expect.objectContaining({ email: 'yes@client.com', type: 'play' }),
    ]);
    const completion = await shares.completionOf(db, share.id, [videoId]);
    expect(completion.byVideo).toEqual([{ videoId, average: 0.5, started: 1 }]);
    expect(completion.average).toBe(0.5);
    const page = await shares.list(db, { limit: 10, now: tick() });
    expect(page.items.map((item) => ({ opens: item.opens, plays: item.plays }))).toEqual([
      { opens: 1, plays: 2 },
    ]);
    const global = await adminAnalytics.globalAnalytics(db, { since: 0, now: tick() });
    expect(global.totals.plays).toBe(1);
    expect(global.totals.watchedMs).toBe(1_000);
    expect(global.totals.forwards).toBe(0);
    expect(global.recentForwards).toEqual([]);
    expect(global.topByPlays).toEqual([
      expect.objectContaining({ videoId, plays: 1, watchedMs: 1_000 }),
    ]);
    expect(await adminAnalytics.videoEngagement(db, videoId)).toMatchObject({
      views: 1,
      plays: 2,
    });
    const people = await shares.viewersOf(db, share.id, 10);
    const declined = people.find((person) => person.email === 'no@client.com');
    expect(
      summarizeViewers(
        declined ? [declined] : [],
        await shares.viewStatsFor(db, share.id, [declinedId]),
        new Map([[videoId, 90_000]]),
      ),
    ).toEqual([
      expect.objectContaining({
        email: 'no@client.com',
        opens: null,
        plays: null,
        watchedMs: null,
        completionByVideo: null,
      }),
    ]);
  });
});

describe('stats.upsertViewStat', () => {
  it('requires the consent predicate on both upsert functions', () => {
    expect(stats.viewStatUpsert.length).toBe(4);
    expect(stats.upsertViewStat.length).toBe(4);
  });

  async function fixture() {
    const owner = await seedUser();
    const videoId = await seedVideo();
    const share = await shares.create(db, {
      tokenHash: 'h',
      createdBy: owner.id,
      expiresAt: null,
      createdAt: tick(),
    });
    const viewerId = newId();
    await db.insert(schema.viewers).values({
      id: viewerId,
      shareId: share.id,
      email: 'v@client.com',
      domain: 'client.com',
      origin: 'invited',
      firstVerifiedAt: tick(),
      lastSeenAt: tick(),
    });
    return { key: { shareId: share.id, viewerId, videoId } };
  }

  it('creates the row on first call', async () => {
    const { key } = await fixture();
    await stats.upsertViewStat(db, key, { opens: 1, at: 10 }, sql`1`);
    expect(await stats.get(db, key)).toMatchObject({
      opens: 1,
      plays: 0,
      watchedMs: 0,
      maxPositionMs: 0,
      completed: false,
      lastAt: 10,
    });
  });

  it('accumulates watched_ms and counters, and keeps the maximum position', async () => {
    const { key } = await fixture();
    await stats.upsertViewStat(
      db,
      key,
      { plays: 1, watchedMs: 10_000, positionMs: 40_000, at: 10 },
      sql`1`,
    );
    await stats.upsertViewStat(db, key, { watchedMs: 10_000, positionMs: 20_000, at: 20 }, sql`1`);
    await stats.upsertViewStat(db, key, { watchedMs: 5_000, positionMs: 55_000, at: 30 }, sql`1`);
    await stats.upsertViewStat(db, key, { watchedMs: 1_000, positionMs: 30_000, at: 25 }, sql`1`);
    expect(await stats.get(db, key)).toMatchObject({
      plays: 1,
      watchedMs: 26_000,
      maxPositionMs: 55_000,
      lastAt: 30,
    });
  });

  it('latches completed once true', async () => {
    const { key } = await fixture();
    await stats.upsertViewStat(db, key, { completed: true, at: 10 }, sql`1`);
    await stats.upsertViewStat(db, key, { completed: false, watchedMs: 1, at: 11 }, sql`1`);
    expect((await stats.get(db, key))?.completed).toBe(true);
  });

  it('is atomic under concurrent updates', async () => {
    const { key } = await fixture();
    await Promise.all(
      Array.from({ length: 10 }, (_, i) =>
        stats.upsertViewStat(db, key, { watchedMs: 1_000, positionMs: i * 1000, at: i }, sql`1`),
      ),
    );
    expect(await stats.get(db, key)).toMatchObject({ watchedMs: 10_000, maxPositionMs: 9_000 });
  });
});

describe('search_fts (FTS5)', () => {
  async function chunk(videoId: string, versionId: string, text: string) {
    const id = newId();
    await db
      .insert(schema.searchChunks)
      .values({ id, videoId, versionId, kind: 'transcript', text });
    return id;
  }
  async function match(q: string): Promise<string[]> {
    const { results } = await env.DB.prepare(
      `SELECT c.id FROM search_fts f JOIN search_chunks c ON c.rowid = f.rowid WHERE search_fts MATCH ?1 ORDER BY c.id`,
    )
      .bind(q)
      .all<{ id: string }>();
    return results.map((r) => r.id);
  }
  async function version() {
    const videoId = await seedVideo();
    const versionId = newId();
    await db
      .insert(schema.videoVersions)
      .values({ id: versionId, videoId, number: 1, createdAt: tick() });
    return { videoId, versionId };
  }

  it('makes an inserted chunk matchable', async () => {
    const { videoId, versionId } = await version();
    const a = await chunk(videoId, versionId, 'Please settle the invoice by Friday');
    await chunk(videoId, versionId, 'Nothing relevant here');
    expect(await match('invoice')).toEqual([a]);
  });

  it('stops matching deleted chunks and re-indexes updated ones', async () => {
    const { videoId, versionId } = await version();
    const a = await chunk(videoId, versionId, 'the invoice');
    const b = await chunk(videoId, versionId, 'the contract');

    await db.delete(schema.searchChunks).where(eq(schema.searchChunks.id, a));
    expect(await match('invoice')).toEqual([]);

    await db
      .update(schema.searchChunks)
      .set({ text: 'the invoice again' })
      .where(eq(schema.searchChunks.id, b));
    expect(await match('invoice')).toEqual([b]);
    expect(await match('contract')).toEqual([]);
  });
});

describe('recordEvent', () => {
  async function viewerOn(shareId: string, email: string) {
    const at = tick();
    const id = newId(at);
    await db.insert(schema.viewers).values({
      id,
      shareId,
      email,
      domain: 'client.com',
      origin: 'invited',
      firstVerifiedAt: at,
      lastSeenAt: at,
    });
    return id;
  }

  const play = (shareId: string, viewerId: string, videoId: string, at: number) =>
    viewers.recordEvent(db, {
      shareId,
      viewerId,
      videoId,
      type: 'play',
      positionMs: 10,
      watchedMs: 0,
      delta: { plays: 1, positionMs: 10 },
      at,
    });

  const lastSeen = async (viewerId: string) => {
    const [viewer] = await db
      .select({ lastSeenAt: schema.viewers.lastSeenAt })
      .from(schema.viewers)
      .where(eq(schema.viewers.id, viewerId));
    return viewer?.lastSeenAt;
  };

  it('writes an event while analytics are allowed, and erases it when the viewer withdraws', async () => {
    const owner = await seedUser();
    const share = await shares.create(db, {
      tokenHash: 'events',
      createdBy: owner.id,
      title: 'Reel',
      expiresAt: null,
      createdAt: tick(),
    });
    const videoId = await seedVideo();
    const viewerId = await viewerOn(share.id, 'ada@client.example');
    const allowedAt = tick();
    await rooms.recordConsent(db, {
      viewerId,
      analytics: true,
      policyVersion: CONSENT_POLICY_VERSION,
      at: allowedAt,
    });
    await play(share.id, viewerId, videoId, tick());

    const withdrawnAt = tick();
    await rooms.recordConsent(db, {
      viewerId,
      analytics: false,
      policyVersion: CONSENT_POLICY_VERSION,
      at: withdrawnAt,
    });
    await play(share.id, viewerId, videoId, tick());

    const silent = await viewerOn(share.id, 'no.choice@client.example');
    await play(share.id, silent, videoId, tick());

    const events = await db
      .select({ createdAt: schema.viewEvents.createdAt, viewerId: schema.viewEvents.viewerId })
      .from(schema.viewEvents);
    expect(events).toEqual([]);
    expect(await stats.get(db, { shareId: share.id, viewerId, videoId })).toBeNull();
    expect(await stats.get(db, { shareId: share.id, viewerId: silent, videoId })).toBeNull();
    const receipts = await db
      .select({ analytics: schema.viewerConsents.analytics })
      .from(schema.viewerConsents)
      .orderBy(schema.viewerConsents.decidedAt);
    expect(receipts).toEqual([{ analytics: true }, { analytics: false }]);
    await expectErasureAudit(viewerId, 'ada@client.example', withdrawnAt, {
      viewEvents: 1,
      viewStats: 1,
    });
  });

  it('records a denial when that viewer has no watch history', async () => {
    const owner = await seedUser();
    const share = await shares.create(db, {
      tokenHash: 'empty-deny',
      createdBy: owner.id,
      title: 'Reel',
      expiresAt: null,
      createdAt: tick(),
    });
    const viewerId = await viewerOn(share.id, 'empty@client.example');
    const deniedAt = tick();
    await rooms.recordConsent(db, {
      viewerId,
      analytics: false,
      policyVersion: CONSENT_POLICY_VERSION,
      at: deniedAt,
    });
    await rooms.recordConsent(db, {
      viewerId,
      analytics: false,
      policyVersion: CONSENT_POLICY_VERSION,
      at: tick(),
    });

    expect(await db.select({ id: schema.viewEvents.id }).from(schema.viewEvents)).toEqual([]);
    expect(await db.select({ viewerId: schema.viewStats.viewerId }).from(schema.viewStats)).toEqual(
      [],
    );
    const receipts = await db
      .select({ analytics: schema.viewerConsents.analytics })
      .from(schema.viewerConsents);
    expect(receipts).toEqual([{ analytics: false }]);
    await expectErasureAudit(viewerId, 'empty@client.example', deniedAt, {
      viewEvents: 0,
      viewStats: 0,
    });
  });

  it('an allow records the choice and leaves watch history in place', async () => {
    const owner = await seedUser();
    const share = await shares.create(db, {
      tokenHash: 'allow-keeps',
      createdBy: owner.id,
      title: 'Reel',
      expiresAt: null,
      createdAt: tick(),
    });
    const videoId = await seedVideo();
    const viewerId = await viewerOn(share.id, 'allow@client.example');
    const allowedAt = tick();
    await rooms.recordConsent(db, {
      viewerId,
      analytics: true,
      policyVersion: CONSENT_POLICY_VERSION,
      at: allowedAt,
    });
    const watchedAt = tick();
    await play(share.id, viewerId, videoId, watchedAt);
    await rooms.recordConsent(db, {
      viewerId,
      analytics: true,
      policyVersion: CONSENT_POLICY_VERSION,
      at: tick(),
    });

    const events = await db
      .select({ createdAt: schema.viewEvents.createdAt })
      .from(schema.viewEvents);
    expect(events).toEqual([{ createdAt: watchedAt }]);
    expect((await stats.get(db, { shareId: share.id, viewerId, videoId }))?.plays).toBe(1);
    expect(
      await db.select({ id: schema.viewerConsents.id }).from(schema.viewerConsents),
    ).toHaveLength(1);
    expect(
      await db
        .select({ id: schema.auditLog.id })
        .from(schema.auditLog)
        .where(eq(schema.auditLog.action, 'viewer.watch_erasure')),
    ).toEqual([]);
  });

  it("erases only the withdrawing viewer's watch history", async () => {
    const owner = await seedUser();
    const share = await shares.create(db, {
      tokenHash: 'two-viewers',
      createdBy: owner.id,
      title: 'Reel',
      expiresAt: null,
      createdAt: tick(),
    });
    const videoId = await seedVideo();
    const ada = await viewerOn(share.id, 'ada.keep@client.example');
    const ben = await viewerOn(share.id, 'ben.keep@client.example');
    for (const viewerId of [ada, ben]) {
      await rooms.recordConsent(db, {
        viewerId,
        analytics: true,
        policyVersion: CONSENT_POLICY_VERSION,
        at: tick(),
      });
    }
    await play(share.id, ada, videoId, tick());
    const benWatched = tick();
    await play(share.id, ben, videoId, benWatched);
    const withdrawnAt = tick();
    await rooms.recordConsent(db, {
      viewerId: ada,
      analytics: false,
      policyVersion: CONSENT_POLICY_VERSION,
      at: withdrawnAt,
    });

    const events = await db
      .select({ createdAt: schema.viewEvents.createdAt, viewerId: schema.viewEvents.viewerId })
      .from(schema.viewEvents);
    expect(events).toEqual([{ createdAt: benWatched, viewerId: ben }]);
    expect(await stats.get(db, { shareId: share.id, viewerId: ada, videoId })).toBeNull();
    expect((await stats.get(db, { shareId: share.id, viewerId: ben, videoId }))?.plays).toBe(1);
    await expectErasureAudit(ada, 'ada.keep@client.example', withdrawnAt, {
      viewEvents: 1,
      viewStats: 1,
    });
  });

  it("a denial erases that viewer's calculator, brief, and clock rows and leaves the other buyer", async () => {
    const owner = await seedUser();
    const share = await shares.create(db, {
      tokenHash: 'buyer-erase',
      createdBy: owner.id,
      title: 'Reel',
      expiresAt: null,
      createdAt: tick(),
    });
    const videoId = await seedVideo();
    const ada = await viewerOn(share.id, 'ada.room@client.example');
    const ben = await viewerOn(share.id, 'ben.room@client.example');
    const at = tick();
    const questionId = newId(at);
    await db.insert(schema.shareQuestions).values({
      id: questionId,
      shareId: share.id,
      viewerId: ada,
      videoId,
      body: 'How many days?',
      createdAt: at,
    });
    await db.insert(schema.buyerContentClock).values([
      { kind: 'question', key: `${ada}:${questionId}`, firstStoredAt: at },
      { kind: 'entry', key: `${share.id}:${ada}:days`, firstStoredAt: at },
      { kind: 'open', key: `${share.id}:${ada}`, firstStoredAt: at },
      { kind: 'brief', key: `${share.id}:${ada}`, firstStoredAt: at },
      { kind: 'entry', key: `${share.id}:${ben}:days`, firstStoredAt: at },
      { kind: 'open', key: `${share.id}:${ben}`, firstStoredAt: at },
      { kind: 'brief', key: `${share.id}:${ben}`, firstStoredAt: at },
    ]);
    await db.insert(schema.assumptionEntries).values([
      {
        id: newId(at),
        shareId: share.id,
        viewerId: ada,
        assumptionId: 'days',
        value: 12,
        unit: 'days',
        firstStoredAt: at,
      },
      {
        id: newId(at + 1),
        shareId: share.id,
        viewerId: ben,
        assumptionId: 'days',
        value: 4,
        unit: 'days',
        firstStoredAt: at,
      },
    ]);
    await db.insert(schema.calculatorOpens).values([
      { shareId: share.id, viewerId: ada, firstStoredAt: at },
      { shareId: share.id, viewerId: ben, firstStoredAt: at },
    ]);
    await db.insert(schema.championBriefs).values([
      {
        id: newId(at),
        shareId: share.id,
        viewerId: ada,
        status: 'draft',
        body: 'Ada brief',
        firstStoredAt: at,
      },
      {
        id: newId(at + 1),
        shareId: share.id,
        viewerId: ben,
        status: 'draft',
        body: 'Ben brief',
        firstStoredAt: at,
      },
    ]);

    await rooms.recordConsent(db, {
      viewerId: ada,
      analytics: false,
      policyVersion: CONSENT_POLICY_VERSION,
      at: tick(),
    });

    const assumptions = await db
      .select({ viewerId: schema.assumptionEntries.viewerId })
      .from(schema.assumptionEntries);
    const opens = await db
      .select({ viewerId: schema.calculatorOpens.viewerId })
      .from(schema.calculatorOpens);
    const briefs = await db
      .select({ viewerId: schema.championBriefs.viewerId })
      .from(schema.championBriefs);
    const clocks = await db
      .select({ kind: schema.buyerContentClock.kind, key: schema.buyerContentClock.key })
      .from(schema.buyerContentClock);
    const questions = await db.select({ id: schema.shareQuestions.id }).from(schema.shareQuestions);
    expect(assumptions).toEqual([{ viewerId: ben }]);
    expect(opens).toEqual([{ viewerId: ben }]);
    expect(briefs).toEqual([{ viewerId: ben }]);
    expect(clocks.sort((a, b) => `${a.kind}:${a.key}`.localeCompare(`${b.kind}:${b.key}`))).toEqual(
      [
        { kind: 'brief', key: `${share.id}:${ben}` },
        { kind: 'entry', key: `${share.id}:${ben}:days` },
        { kind: 'open', key: `${share.id}:${ben}` },
        { kind: 'question', key: `${ada}:${questionId}` },
      ].sort((a, b) => `${a.kind}:${a.key}`.localeCompare(`${b.kind}:${b.key}`)),
    );
    expect(questions).toEqual([{ id: questionId }]);
  });

  it('a play injected between the receipt and the deletes does not remain, and the receipt is first', async () => {
    const owner = await seedUser();
    const share = await shares.create(db, {
      tokenHash: 'race',
      createdBy: owner.id,
      title: 'Reel',
      expiresAt: null,
      createdAt: tick(),
    });
    const videoId = await seedVideo();
    const viewerId = await viewerOn(share.id, 'ada.race@client.example');
    await rooms.recordConsent(db, {
      viewerId,
      analytics: true,
      policyVersion: CONSENT_POLICY_VERSION,
      at: tick(),
    });
    const watchedAt = tick();
    await play(share.id, viewerId, videoId, watchedAt);

    const racedAt = tick();
    const withdrawnAt = racedAt - 1;
    const realBatch = db.batch.bind(db);
    let injected = false;
    const kindOf = (query: string) => {
      if (/insert\s+into\s+"?viewer_consents"?/i.test(query)) return 'receipt';
      if (/insert\s+into\s+"?audit_log"?/i.test(query)) return 'audit';
      if (/update\s+"?viewers"?/i.test(query) && /last_seen_at/i.test(query)) return 'seen';
      if (/delete\s+from\s+"?view_events"?/i.test(query)) return 'events';
      if (/delete\s+from\s+"?view_stats"?/i.test(query)) return 'stats';
      if (/delete\s+from\s+"?buyer_content_clock"?/i.test(query)) return 'clocks';
      if (/delete\s+from\s+"?assumption_entries"?/i.test(query)) return 'entries';
      if (/delete\s+from\s+"?calculator_opens"?/i.test(query)) return 'opens';
      if (/delete\s+from\s+"?champion_briefs"?/i.test(query)) return 'briefs';
      return query;
    };
    const denialBatch = [
      'receipt',
      'audit',
      'seen',
      'events',
      'stats',
      'clocks',
      'entries',
      'opens',
      'briefs',
    ];
    const hooked = new Proxy(db, {
      get(target, prop, receiver) {
        if (prop !== 'batch') {
          const value: unknown = Reflect.get(target, prop, receiver);
          return typeof value === 'function' ? value.bind(target) : value;
        }
        return async (statements: readonly { toSQL(): { sql: string } }[]) => {
          const kinds = statements.map((statement) => kindOf(statement.toSQL().sql));
          // Receipt, then the audit, then the visit time, then the deletes. Moving a delete ahead of the receipt fails here.
          expect(kinds).toEqual(denialBatch);
          const [receipt, ...rest] = statements;
          await realBatch([receipt] as unknown as Parameters<Db['batch']>[0]);
          injected = true;
          await play(share.id, viewerId, videoId, racedAt);
          await stats.upsertViewStat(
            db,
            { shareId: share.id, viewerId, videoId },
            { plays: 1, positionMs: 20, at: racedAt },
            sql`${shares.latestAnalyticsSql(sql`${viewerId}`)} = 1`,
          );
          await realBatch(rest as unknown as Parameters<Db['batch']>[0]);
        };
      },
    }) as Db;
    await rooms.recordConsent(hooked, {
      viewerId,
      analytics: false,
      policyVersion: CONSENT_POLICY_VERSION,
      at: withdrawnAt,
    });

    expect(injected).toBe(true);
    const events = await db
      .select({ createdAt: schema.viewEvents.createdAt, viewerId: schema.viewEvents.viewerId })
      .from(schema.viewEvents)
      .orderBy(schema.viewEvents.createdAt);
    expect(events).toEqual([]);
    expect(await stats.get(db, { shareId: share.id, viewerId, videoId })).toBeNull();
    const [viewer] = await db
      .select({ lastSeenAt: schema.viewers.lastSeenAt })
      .from(schema.viewers)
      .where(eq(schema.viewers.id, viewerId));
    expect(viewer?.lastSeenAt).toBe(withdrawnAt);
    expect(viewer?.lastSeenAt).not.toBe(watchedAt);
    expect(viewer?.lastSeenAt).not.toBe(racedAt);
    await expectErasureAudit(viewerId, 'ada.race@client.example', withdrawnAt, {
      viewEvents: 1,
      viewStats: 1,
    });
  });

  it('a failed erasure audit rolls the denial back, and a later denial still erases', async () => {
    const owner = await seedUser();
    const share = await shares.create(db, {
      tokenHash: 'audit-fail',
      createdBy: owner.id,
      title: 'Reel',
      expiresAt: null,
      createdAt: tick(),
    });
    const videoId = await seedVideo();
    const viewerId = await viewerOn(share.id, 'ada.audit@client.example');
    const allowedAt = tick();
    await rooms.recordConsent(db, {
      viewerId,
      analytics: true,
      policyVersion: CONSENT_POLICY_VERSION,
      at: allowedAt,
    });
    const watchedAt = tick();
    await play(share.id, viewerId, videoId, watchedAt);
    const deniedAt = tick();
    await env.DB.exec(
      `CREATE TRIGGER fail_watch_erasure BEFORE INSERT ON audit_log WHEN NEW.action = 'viewer.watch_erasure' BEGIN SELECT RAISE(ABORT, 'audit down'); END`,
    );
    try {
      await expect(
        rooms.recordConsent(db, {
          viewerId,
          analytics: false,
          policyVersion: CONSENT_POLICY_VERSION,
          at: deniedAt,
        }),
      ).rejects.toThrow(/audit down/);
    } finally {
      await env.DB.exec('DROP TRIGGER IF EXISTS fail_watch_erasure');
    }

    const events = await db
      .select({ createdAt: schema.viewEvents.createdAt })
      .from(schema.viewEvents);
    expect(events).toEqual([{ createdAt: watchedAt }]);
    expect((await stats.get(db, { shareId: share.id, viewerId, videoId }))?.plays).toBe(1);
    const receipts = await db
      .select({ analytics: schema.viewerConsents.analytics })
      .from(schema.viewerConsents);
    expect(receipts).toEqual([{ analytics: true }]);
    expect(
      await db
        .select({ id: schema.auditLog.id })
        .from(schema.auditLog)
        .where(eq(schema.auditLog.action, 'viewer.watch_erasure')),
    ).toEqual([]);

    const retriedAt = tick();
    await rooms.recordConsent(db, {
      viewerId,
      analytics: false,
      policyVersion: CONSENT_POLICY_VERSION,
      at: retriedAt,
    });
    expect(await db.select({ id: schema.viewEvents.id }).from(schema.viewEvents)).toEqual([]);
    expect(await stats.get(db, { shareId: share.id, viewerId, videoId })).toBeNull();
    await expectErasureAudit(viewerId, 'ada.audit@client.example', retriedAt, {
      viewEvents: 1,
      viewStats: 1,
    });
  });

  it('a denial sets last_seen_at to the deny time, not the earlier visit', async () => {
    const owner = await seedUser();
    const share = await shares.create(db, {
      tokenHash: 'seen-deny',
      createdBy: owner.id,
      title: 'Reel',
      expiresAt: null,
      createdAt: tick(),
    });
    const videoId = await seedVideo();
    const viewerId = await viewerOn(share.id, 'ada.seen@client.example');
    const otherId = await viewerOn(share.id, 'ben.seen@client.example');
    const otherSeen = await lastSeen(otherId);
    const beforeAllow = await lastSeen(viewerId);
    await rooms.recordConsent(db, {
      viewerId,
      analytics: true,
      policyVersion: CONSENT_POLICY_VERSION,
      at: tick(),
    });
    expect(await lastSeen(viewerId)).toBe(beforeAllow);

    const watchedAt = tick();
    await play(share.id, viewerId, videoId, watchedAt);
    expect(await lastSeen(viewerId)).toBe(watchedAt);

    const deniedAt = tick();
    await rooms.recordConsent(db, {
      viewerId,
      analytics: false,
      policyVersion: CONSENT_POLICY_VERSION,
      at: deniedAt,
    });
    expect(await lastSeen(viewerId)).toBe(deniedAt);
    expect(await lastSeen(viewerId)).not.toBe(watchedAt);
    expect(await lastSeen(otherId)).toBe(otherSeen);
  });

  it('a later failure rolls the last_seen change back with the receipt, the audit and the deletes', async () => {
    const owner = await seedUser();
    const share = await shares.create(db, {
      tokenHash: 'seen-rollback',
      createdBy: owner.id,
      title: 'Reel',
      expiresAt: null,
      createdAt: tick(),
    });
    const videoId = await seedVideo();
    const viewerId = await viewerOn(share.id, 'ada.rollback@client.example');
    await rooms.recordConsent(db, {
      viewerId,
      analytics: true,
      policyVersion: CONSENT_POLICY_VERSION,
      at: tick(),
    });
    const watchedAt = tick();
    await play(share.id, viewerId, videoId, watchedAt);

    const kindOf = (query: string) => {
      if (/insert\s+into\s+"?viewer_consents"?/i.test(query)) return 'receipt';
      if (/insert\s+into\s+"?audit_log"?/i.test(query)) return 'audit';
      if (/update\s+"?viewers"?/i.test(query) && /last_seen_at/i.test(query)) return 'seen';
      if (/delete\s+from\s+"?view_events"?/i.test(query)) return 'events';
      if (/delete\s+from\s+"?view_stats"?/i.test(query)) return 'stats';
      if (/delete\s+from\s+"?buyer_content_clock"?/i.test(query)) return 'clocks';
      if (/delete\s+from\s+"?assumption_entries"?/i.test(query)) return 'entries';
      if (/delete\s+from\s+"?calculator_opens"?/i.test(query)) return 'opens';
      if (/delete\s+from\s+"?champion_briefs"?/i.test(query)) return 'briefs';
      return query;
    };
    const realBatch = db.batch.bind(db);
    let kinds: string[] = [];
    const hooked = new Proxy(db, {
      get(target, prop, receiver) {
        if (prop !== 'batch') {
          const value: unknown = Reflect.get(target, prop, receiver);
          return typeof value === 'function' ? value.bind(target) : value;
        }
        return async (statements: readonly { toSQL(): { sql: string } }[]) => {
          kinds = statements.map((statement) => kindOf(statement.toSQL().sql));
          await realBatch(statements as unknown as Parameters<Db['batch']>[0]);
        };
      },
    }) as Db;

    const deniedAt = tick();
    await env.DB.exec(
      `CREATE TRIGGER fail_event_erase BEFORE DELETE ON view_events BEGIN SELECT RAISE(ABORT, 'events down'); END`,
    );
    try {
      await expect(
        rooms.recordConsent(hooked, {
          viewerId,
          analytics: false,
          policyVersion: CONSENT_POLICY_VERSION,
          at: deniedAt,
        }),
      ).rejects.toThrow(/events down/);
    } finally {
      await env.DB.exec('DROP TRIGGER IF EXISTS fail_event_erase');
    }

    // The visit-time write sits before the delete that fails, in the same batch.
    expect(kinds).toEqual([
      'receipt',
      'audit',
      'seen',
      'events',
      'stats',
      'clocks',
      'entries',
      'opens',
      'briefs',
    ]);
    expect(await lastSeen(viewerId)).toBe(watchedAt);
    expect(
      await db.select({ analytics: schema.viewerConsents.analytics }).from(schema.viewerConsents),
    ).toEqual([{ analytics: true }]);
    expect(
      await db
        .select({ id: schema.auditLog.id })
        .from(schema.auditLog)
        .where(eq(schema.auditLog.action, 'viewer.watch_erasure')),
    ).toEqual([]);
    expect(
      await db.select({ createdAt: schema.viewEvents.createdAt }).from(schema.viewEvents),
    ).toEqual([{ createdAt: watchedAt }]);
    expect((await stats.get(db, { shareId: share.id, viewerId, videoId }))?.plays).toBe(1);
  });

  it('a repeated denial does not move last_seen_at or write again', async () => {
    const owner = await seedUser();
    const share = await shares.create(db, {
      tokenHash: 'seen-repeat',
      createdBy: owner.id,
      title: 'Reel',
      expiresAt: null,
      createdAt: tick(),
    });
    const videoId = await seedVideo();
    const viewerId = await viewerOn(share.id, 'ada.repeat@client.example');
    await rooms.recordConsent(db, {
      viewerId,
      analytics: true,
      policyVersion: CONSENT_POLICY_VERSION,
      at: tick(),
    });
    await play(share.id, viewerId, videoId, tick());
    const deniedAt = tick();
    await rooms.recordConsent(db, {
      viewerId,
      analytics: false,
      policyVersion: CONSENT_POLICY_VERSION,
      at: deniedAt,
    });
    const seen = await lastSeen(viewerId);
    const receipts = await db.select({ id: schema.viewerConsents.id }).from(schema.viewerConsents);
    const audits = await db
      .select({ id: schema.auditLog.id })
      .from(schema.auditLog)
      .where(eq(schema.auditLog.action, 'viewer.watch_erasure'));

    await rooms.recordConsent(db, {
      viewerId,
      analytics: false,
      policyVersion: CONSENT_POLICY_VERSION,
      at: tick(),
    });

    expect(await lastSeen(viewerId)).toBe(seen);
    expect(await db.select({ id: schema.viewerConsents.id }).from(schema.viewerConsents)).toEqual(
      receipts,
    );
    expect(
      await db
        .select({ id: schema.auditLog.id })
        .from(schema.auditLog)
        .where(eq(schema.auditLog.action, 'viewer.watch_erasure')),
    ).toEqual(audits);
    expect(await stats.get(db, { shareId: share.id, viewerId, videoId })).toBeNull();
  });
});

describe('admin video processing list', () => {
  async function seedCurrent(status: 'uploading' | 'processing' | 'failed') {
    const at = tick();
    const videoId = newId(at);
    const versionId = newId(at);
    await db.insert(schema.videos).values({
      id: videoId,
      title: status,
      status: 'processing',
      createdAt: at,
      updatedAt: at,
    });
    await db.insert(schema.videoVersions).values({
      id: versionId,
      videoId,
      number: 1,
      status,
      createdAt: at,
    });
    await db
      .update(schema.videos)
      .set({ currentVersionId: versionId })
      .where(eq(schema.videos.id, videoId));
    return videoId;
  }

  it('counts an upload that has not finished as processing', async () => {
    const uploading = await seedCurrent('uploading');
    const processing = await seedCurrent('processing');
    await seedCurrent('failed');

    const page = await adminVideos.list(db, { versionStatus: 'processing', limit: 10 });
    expect(page.items.map((item) => item.id).sort()).toEqual([uploading, processing].sort());
    expect((await adminVideos.summaryCounts(db, tick())).processing).toBe(2);
  });
});
