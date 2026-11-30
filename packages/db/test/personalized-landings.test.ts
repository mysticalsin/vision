import { env } from 'cloudflare:test';
import { eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import { newId } from '@vision/core';
import {
  createDb,
  isForeignKeyViolation,
  isUniqueViolation,
  personalizedLandingsRepo,
  schema,
  users,
  type Db,
  type PersonalizedLandingRow,
  type PersonalizedLandingStatus,
  type PersonalizedLandingVideoRow,
  type VideoStatus,
} from '../src/index.js';

const db: Db = createDb(env.DB);

let clock = 1_750_000_000_000;
const tick = () => (clock += 1000);

beforeEach(async () => {
  await db.batch([
    db.delete(schema.personalizedLandingVideos),
    db.delete(schema.personalizedLandings),
    db.delete(schema.videos),
    db.delete(schema.users),
  ]);
});

async function rejection(p: Promise<unknown>): Promise<unknown> {
  try {
    await p;
  } catch (err) {
    return err;
  }
  throw new Error('expected promise to reject');
}

async function seedUser(email = 'landing.author@example.invalid') {
  return users.create(db, { email, role: 'admin', createdAt: tick() });
}

async function seedVideo(
  overrides: Partial<typeof schema.videos.$inferInsert> & { status?: VideoStatus } = {},
) {
  const now = tick();
  const row: typeof schema.videos.$inferInsert = {
    id: newId(now),
    title: 'Customer story video',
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

const SAMPLE_SPEC: Record<string, unknown> = {
  version: 1,
  hero: { headline: 'Tailored digital transformation', cta: 'Watch screening' },
};

const SAMPLE_PACK: Record<string, unknown> = {
  facts: [{ id: 'f1', value: '12,000 engineers' }],
};

const SAMPLE_QUALITY: Record<string, unknown> = {
  score: 94,
  passed: true,
};

const SAMPLE_SOURCES: unknown[] = [
  { kind: 'fact', id: 'f1' },
  { kind: 'video', id: 'v1' },
];

describe('personalizedLandingsRepo', () => {
  it('inserts a landing with attached Vision videos and finds by id and slug', async () => {
    const author = await seedUser();
    const videoA = await seedVideo({ title: 'Case study A' });
    const videoB = await seedVideo({ title: 'Case study B' });
    const createdAt = tick();
    const landingId = newId(createdAt);

    const inserted: PersonalizedLandingRow = await personalizedLandingsRepo.insertLanding(db, {
      id: landingId,
      slug: 'amaris-acme-2026',
      customer: 'amaris',
      recipientCompany: 'Acme Corp',
      title: 'Amaris x Acme Corp',
      specJson: SAMPLE_SPEC,
      packJson: SAMPLE_PACK,
      qualityJson: SAMPLE_QUALITY,
      sourcesJson: SAMPLE_SOURCES,
      createdBy: author.id,
      createdAt,
      videos: [
        { videoId: videoB, position: 2, caption: 'Deep dive', featured: false },
        { videoId: videoA, position: 0, caption: 'Executive intro', featured: true },
      ],
    });

    expect(inserted).toEqual({
      id: landingId,
      slug: 'amaris-acme-2026',
      customer: 'amaris',
      recipientCompany: 'Acme Corp',
      title: 'Amaris x Acme Corp',
      status: 'draft',
      archetype: 'cinematic-screening',
      anonymized: false,
      specJson: SAMPLE_SPEC,
      packJson: SAMPLE_PACK,
      qualityJson: SAMPLE_QUALITY,
      sourcesJson: SAMPLE_SOURCES,
      engine: 'deterministic',
      createdBy: author.id,
      createdAt,
      updatedAt: createdAt,
      publishedAt: null,
    });

    expect(await personalizedLandingsRepo.findById(db, landingId)).toEqual(inserted);
    expect(await personalizedLandingsRepo.findBySlug(db, 'amaris-acme-2026')).toEqual(inserted);
    expect(await personalizedLandingsRepo.findById(db, 'missing-id')).toBeNull();
    expect(await personalizedLandingsRepo.findBySlug(db, 'missing-slug')).toBeNull();

    const attached: PersonalizedLandingVideoRow[] =
      await personalizedLandingsRepo.listVideosForLanding(db, landingId);
    expect(attached).toEqual([
      {
        landingId,
        videoId: videoA,
        position: 0,
        caption: 'Executive intro',
        featured: true,
      },
      {
        landingId,
        videoId: videoB,
        position: 2,
        caption: 'Deep dive',
        featured: false,
      },
    ]);
  });

  it('applies column defaults when optional fields are omitted on insert', async () => {
    const author = await seedUser();
    const createdAt = tick();
    const landingId = newId(createdAt);

    const row = await personalizedLandingsRepo.insertLanding(db, {
      id: landingId,
      slug: 'mantu-minimal',
      customer: 'mantu',
      title: 'Mantu Minimal Brief',
      specJson: { sections: [] },
      packJson: {},
      qualityJson: { score: 100 },
      createdBy: author.id,
      createdAt,
    });

    expect(row.recipientCompany).toBe('');
    expect(row.status).toBe('draft');
    expect(row.archetype).toBe('cinematic-screening');
    expect(row.anonymized).toBe(false);
    expect(row.sourcesJson).toEqual([]);
    expect(row.engine).toBe('deterministic');
    expect(row.publishedAt).toBeNull();
    expect(await personalizedLandingsRepo.listVideosForLanding(db, landingId)).toEqual([]);
  });

  it('controls public visibility in findPublishedBySlug and manages publishedAt across status transitions', async () => {
    const author = await seedUser();
    const createdAt = tick();
    const landingId = newId(createdAt);

    await personalizedLandingsRepo.insertLanding(db, {
      id: landingId,
      slug: 'visibility-slug',
      customer: 'mantu',
      title: 'Visibility Check',
      specJson: SAMPLE_SPEC,
      packJson: SAMPLE_PACK,
      qualityJson: SAMPLE_QUALITY,
      createdBy: author.id,
      createdAt,
    });

    // Draft is hidden from public slug lookup, visible to internal slug lookup.
    expect(await personalizedLandingsRepo.findBySlug(db, 'visibility-slug')).not.toBeNull();
    expect(await personalizedLandingsRepo.findPublishedBySlug(db, 'visibility-slug')).toBeNull();

    // Publish -> visible and sets publishedAt.
    const publishedAt = tick();
    const published = await personalizedLandingsRepo.setStatus(
      db,
      landingId,
      'published',
      publishedAt,
    );
    expect(published).toMatchObject({
      id: landingId,
      status: 'published',
      publishedAt,
      updatedAt: publishedAt,
    });
    expect(await personalizedLandingsRepo.findPublishedBySlug(db, 'visibility-slug')).toEqual(
      published,
    );

    // Archive -> hidden again, preserves historical publishedAt.
    const archivedAt = tick();
    const archived = await personalizedLandingsRepo.setStatus(
      db,
      landingId,
      'archived',
      archivedAt,
    );
    expect(archived).toMatchObject({
      id: landingId,
      status: 'archived',
      publishedAt,
      updatedAt: archivedAt,
    });
    expect(await personalizedLandingsRepo.findPublishedBySlug(db, 'visibility-slug')).toBeNull();

    // Revert to draft -> hidden, clears publishedAt.
    const revertedAt = tick();
    const draft = await personalizedLandingsRepo.setStatus(db, landingId, 'draft', revertedAt);
    expect(draft).toMatchObject({
      id: landingId,
      status: 'draft',
      publishedAt: null,
      updatedAt: revertedAt,
    });
    expect(await personalizedLandingsRepo.findPublishedBySlug(db, 'visibility-slug')).toBeNull();

    // Unknown landing id returns null.
    expect(
      await personalizedLandingsRepo.setStatus(db, 'no-such-landing', 'published', tick()),
    ).toBeNull();
  });

  it('gates video playback via isVideoPlayableOnPublishedLanding across statuses and attachments', async () => {
    const author = await seedUser();
    const attachedVideo = await seedVideo({ title: 'Attached reel' });
    const unattachedVideo = await seedVideo({ title: 'Unattached reel' });
    const createdAt = tick();
    const landingId = newId(createdAt);

    await personalizedLandingsRepo.insertLanding(db, {
      id: landingId,
      slug: 'playback-gate',
      customer: 'amaris',
      title: 'Playback Gate Page',
      specJson: SAMPLE_SPEC,
      packJson: SAMPLE_PACK,
      qualityJson: SAMPLE_QUALITY,
      createdBy: author.id,
      createdAt,
      videos: [{ videoId: attachedVideo, position: 0, featured: true }],
    });

    // Draft landing: false even for attached video.
    expect(
      await personalizedLandingsRepo.isVideoPlayableOnPublishedLanding(
        db,
        landingId,
        attachedVideo,
      ),
    ).toBe(false);
    expect(
      await personalizedLandingsRepo.isVideoPlayableOnPublishedLanding(
        db,
        landingId,
        unattachedVideo,
      ),
    ).toBe(false);

    // Published landing: true ONLY for attached video, false for unattached or unknown landing.
    await personalizedLandingsRepo.setStatus(db, landingId, 'published', tick());
    expect(
      await personalizedLandingsRepo.isVideoPlayableOnPublishedLanding(
        db,
        landingId,
        attachedVideo,
      ),
    ).toBe(true);
    expect(
      await personalizedLandingsRepo.isVideoPlayableOnPublishedLanding(
        db,
        landingId,
        unattachedVideo,
      ),
    ).toBe(false);
    expect(
      await personalizedLandingsRepo.isVideoPlayableOnPublishedLanding(
        db,
        'other-landing-id',
        attachedVideo,
      ),
    ).toBe(false);

    // Archived landing: false again for the previously playable video.
    await personalizedLandingsRepo.setStatus(db, landingId, 'archived', tick());
    expect(
      await personalizedLandingsRepo.isVideoPlayableOnPublishedLanding(
        db,
        landingId,
        attachedVideo,
      ),
    ).toBe(false);
  });

  it('updates mutable fields and replaces attached videos when videos array is provided', async () => {
    const author = await seedUser();
    const video1 = await seedVideo({ title: 'Video 1' });
    const video2 = await seedVideo({ title: 'Video 2' });
    const video3 = await seedVideo({ title: 'Video 3' });
    const createdAt = tick();
    const landingId = newId(createdAt);

    await personalizedLandingsRepo.insertLanding(db, {
      id: landingId,
      slug: 'update-test',
      customer: 'amaris',
      recipientCompany: 'Initial Co',
      title: 'Initial Title',
      specJson: { v: 1 },
      packJson: { p: 1 },
      qualityJson: { q: 1 },
      sourcesJson: ['s1'],
      createdBy: author.id,
      createdAt,
      videos: [{ videoId: video1, position: 0, caption: 'First', featured: true }],
    });

    // Update scalar fields only (videos omitted) -> existing attached videos are preserved.
    const t1 = tick();
    const scalarUpdated = await personalizedLandingsRepo.updateLanding(db, landingId, {
      title: 'Refined Title',
      recipientCompany: 'Updated Co',
      archetype: 'executive-dossier',
      anonymized: true,
      specJson: { v: 2 },
      packJson: { p: 2 },
      qualityJson: { q: 2 },
      sourcesJson: ['s1', 's2'],
      engine: 'llm-assisted',
      updatedAt: t1,
    });
    expect(scalarUpdated).toMatchObject({
      id: landingId,
      title: 'Refined Title',
      recipientCompany: 'Updated Co',
      archetype: 'executive-dossier',
      anonymized: true,
      specJson: { v: 2 },
      packJson: { p: 2 },
      qualityJson: { q: 2 },
      sourcesJson: ['s1', 's2'],
      engine: 'llm-assisted',
      updatedAt: t1,
    });
    expect(await personalizedLandingsRepo.listVideosForLanding(db, landingId)).toEqual([
      { landingId, videoId: video1, position: 0, caption: 'First', featured: true },
    ]);

    // Update with a replacement videos array -> replaces old video links atomically.
    const t2 = tick();
    const replaced = await personalizedLandingsRepo.updateLanding(db, landingId, {
      updatedAt: t2,
      videos: [
        { videoId: video3, position: 1, caption: 'Third' },
        { videoId: video2, position: 0, caption: 'Second', featured: true },
      ],
    });
    expect(replaced?.updatedAt).toBe(t2);
    expect(await personalizedLandingsRepo.listVideosForLanding(db, landingId)).toEqual([
      { landingId, videoId: video2, position: 0, caption: 'Second', featured: true },
      { landingId, videoId: video3, position: 1, caption: 'Third', featured: false },
    ]);

    // Update with empty videos array -> removes all attached videos.
    const t3 = tick();
    const cleared = await personalizedLandingsRepo.updateLanding(db, landingId, {
      updatedAt: t3,
      videos: [],
    });
    expect(cleared?.updatedAt).toBe(t3);
    expect(await personalizedLandingsRepo.listVideosForLanding(db, landingId)).toEqual([]);

    // Non-existent id returns null cleanly even when videos are provided.
    expect(
      await personalizedLandingsRepo.updateLanding(db, 'missing-landing', {
        title: 'Nope',
        updatedAt: tick(),
      }),
    ).toBeNull();
    expect(
      await personalizedLandingsRepo.updateLanding(db, 'missing-landing', {
        updatedAt: tick(),
        videos: [{ videoId: video1, position: 0 }],
      }),
    ).toBeNull();
  });

  it('lists landings ordered by desc(updatedAt) with customer, status, and limit filters', async () => {
    const author = await seedUser();
    const t1 = tick();
    const t2 = tick();
    const t3 = tick();
    const id1 = newId(t1);
    const id2 = newId(t2);
    const id3 = newId(t3);

    await personalizedLandingsRepo.insertLanding(db, {
      id: id1,
      slug: 'list-1',
      customer: 'amaris',
      title: 'Amaris Draft',
      status: 'draft',
      specJson: SAMPLE_SPEC,
      packJson: SAMPLE_PACK,
      qualityJson: SAMPLE_QUALITY,
      createdBy: author.id,
      createdAt: t1,
    });
    await personalizedLandingsRepo.insertLanding(db, {
      id: id2,
      slug: 'list-2',
      customer: 'mantu',
      title: 'Mantu Published',
      status: 'published',
      specJson: SAMPLE_SPEC,
      packJson: SAMPLE_PACK,
      qualityJson: SAMPLE_QUALITY,
      createdBy: author.id,
      createdAt: t2,
    });
    await personalizedLandingsRepo.insertLanding(db, {
      id: id3,
      slug: 'list-3',
      customer: 'amaris',
      title: 'Amaris Published',
      status: 'published',
      specJson: SAMPLE_SPEC,
      packJson: SAMPLE_PACK,
      qualityJson: SAMPLE_QUALITY,
      createdBy: author.id,
      createdAt: t3,
    });

    const all = await personalizedLandingsRepo.listLandings(db);
    expect(all.map((r) => r.id)).toEqual([id3, id2, id1]);

    // Updating id1 bumps it to the top of desc(updatedAt).
    await personalizedLandingsRepo.updateLanding(db, id1, {
      title: 'Amaris Draft Updated',
      updatedAt: tick(),
    });
    const reordered = await personalizedLandingsRepo.listLandings(db);
    expect(reordered.map((r) => r.id)).toEqual([id1, id3, id2]);

    const amarisOnly = await personalizedLandingsRepo.listLandings(db, { customer: 'amaris' });
    expect(amarisOnly.map((r) => r.id)).toEqual([id1, id3]);

    const publishedOnly = await personalizedLandingsRepo.listLandings(db, {
      status: 'published' satisfies PersonalizedLandingStatus,
    });
    expect(publishedOnly.map((r) => r.id)).toEqual([id3, id2]);

    const amarisPublished = await personalizedLandingsRepo.listLandings(db, {
      customer: 'amaris',
      status: 'published',
    });
    expect(amarisPublished.map((r) => r.id)).toEqual([id3]);

    const limited = await personalizedLandingsRepo.listLandings(db, { limit: 2 });
    expect(limited.map((r) => r.id)).toEqual([id1, id3]);
  });

  it('deletes a landing and cascades its video links without deleting Vision videos', async () => {
    const author = await seedUser();
    const videoId = await seedVideo({ title: 'Preserved Vision Video' });
    const createdAt = tick();
    const landingId = newId(createdAt);

    await personalizedLandingsRepo.insertLanding(db, {
      id: landingId,
      slug: 'cascade-delete-test',
      customer: 'mantu',
      title: 'Cascade Delete Page',
      specJson: SAMPLE_SPEC,
      packJson: SAMPLE_PACK,
      qualityJson: SAMPLE_QUALITY,
      createdBy: author.id,
      createdAt,
      videos: [{ videoId, position: 0, featured: true }],
    });

    expect(await personalizedLandingsRepo.listVideosForLanding(db, landingId)).toHaveLength(1);
    expect(await personalizedLandingsRepo.deleteLanding(db, landingId)).toBe(true);
    expect(await personalizedLandingsRepo.deleteLanding(db, landingId)).toBe(false);

    expect(await personalizedLandingsRepo.findById(db, landingId)).toBeNull();
    const remainingLinks = await db
      .select()
      .from(schema.personalizedLandingVideos)
      .where(eq(schema.personalizedLandingVideos.landingId, landingId));
    expect(remainingLinks).toEqual([]);

    // The underlying Vision video remains intact.
    const existingVideos = await db
      .select({ id: schema.videos.id })
      .from(schema.videos)
      .where(eq(schema.videos.id, videoId));
    expect(existingVideos).toEqual([{ id: videoId }]);
  });

  it('cascades attachment removal when a Vision video is deleted', async () => {
    const author = await seedUser();
    const videoId = await seedVideo({ title: 'Removable Video' });
    const createdAt = tick();
    const landingId = newId(createdAt);

    await personalizedLandingsRepo.insertLanding(db, {
      id: landingId,
      slug: 'video-cascade-test',
      customer: 'amaris',
      title: 'Video Cascade Page',
      status: 'published',
      specJson: SAMPLE_SPEC,
      packJson: SAMPLE_PACK,
      qualityJson: SAMPLE_QUALITY,
      createdBy: author.id,
      createdAt,
      videos: [{ videoId, position: 0 }],
    });

    expect(
      await personalizedLandingsRepo.isVideoPlayableOnPublishedLanding(db, landingId, videoId),
    ).toBe(true);

    await db.delete(schema.videos).where(eq(schema.videos.id, videoId));

    expect(await personalizedLandingsRepo.findById(db, landingId)).not.toBeNull();
    expect(await personalizedLandingsRepo.listVideosForLanding(db, landingId)).toEqual([]);
    expect(
      await personalizedLandingsRepo.isVideoPlayableOnPublishedLanding(db, landingId, videoId),
    ).toBe(false);
  });

  it('enforces slug uniqueness and foreign key constraints', async () => {
    const author = await seedUser();
    const t1 = tick();
    await personalizedLandingsRepo.insertLanding(db, {
      id: newId(t1),
      slug: 'unique-slug',
      customer: 'amaris',
      title: 'First',
      specJson: SAMPLE_SPEC,
      packJson: SAMPLE_PACK,
      qualityJson: SAMPLE_QUALITY,
      createdBy: author.id,
      createdAt: t1,
    });

    const dupErr = await rejection(
      personalizedLandingsRepo.insertLanding(db, {
        id: newId(tick()),
        slug: 'unique-slug',
        customer: 'mantu',
        title: 'Duplicate Slug',
        specJson: SAMPLE_SPEC,
        packJson: SAMPLE_PACK,
        qualityJson: SAMPLE_QUALITY,
        createdBy: author.id,
        createdAt: tick(),
      }),
    );
    expect(isUniqueViolation(dupErr)).toBe(true);

    const badAuthorErr = await rejection(
      personalizedLandingsRepo.insertLanding(db, {
        id: newId(tick()),
        slug: 'bad-author-slug',
        customer: 'amaris',
        title: 'Bad Author',
        specJson: SAMPLE_SPEC,
        packJson: SAMPLE_PACK,
        qualityJson: SAMPLE_QUALITY,
        createdBy: 'nonexistent-user-id',
        createdAt: tick(),
      }),
    );
    expect(isForeignKeyViolation(badAuthorErr)).toBe(true);

    const badVideoLandingId = newId(tick());
    const badVideoErr = await rejection(
      personalizedLandingsRepo.insertLanding(db, {
        id: badVideoLandingId,
        slug: 'bad-video-slug',
        customer: 'amaris',
        title: 'Bad Video',
        specJson: SAMPLE_SPEC,
        packJson: SAMPLE_PACK,
        qualityJson: SAMPLE_QUALITY,
        createdBy: author.id,
        createdAt: tick(),
        videos: [{ videoId: 'nonexistent-video-id', position: 0 }],
      }),
    );
    expect(isForeignKeyViolation(badVideoErr)).toBe(true);
    // Atomic batch rollback: landing row must not persist when video FK fails.
    expect(await personalizedLandingsRepo.findById(db, badVideoLandingId)).toBeNull();
  });
});
