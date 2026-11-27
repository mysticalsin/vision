import { and, desc, eq, inArray, sql } from 'drizzle-orm';
import { LANDING_CONSENT_POLICY_VERSION } from '@vision/core';
import type { Db } from '../client.js';
import { isUniqueViolation } from '../errors.js';
import {
  landingConsents,
  landingPacks,
  landingSessions,
  landingViewEvents,
  landingVisitors,
} from '../schema.js';

export type LandingPack = typeof landingPacks.$inferSelect;

export async function findById(db: Db, id: string): Promise<LandingPack | null> {
  const [row] = await db.select().from(landingPacks).where(eq(landingPacks.id, id)).limit(1);
  return row ?? null;
}

export async function listPacks(db: Db): Promise<LandingPack[]> {
  return db
    .select()
    .from(landingPacks)
    .orderBy(desc(landingPacks.createdAt), desc(landingPacks.id));
}

export async function findBySlug(db: Db, slug: string): Promise<LandingPack | null> {
  const [row] = await db.select().from(landingPacks).where(eq(landingPacks.slug, slug)).limit(1);
  return row ?? null;
}

export async function insertPack(db: Db, row: typeof landingPacks.$inferInsert): Promise<void> {
  await db.insert(landingPacks).values(row);
}

export async function markPublished(db: Db, id: string, at: number): Promise<void> {
  await db
    .update(landingPacks)
    .set({ status: 'published', publishedAt: at, updatedAt: at })
    .where(eq(landingPacks.id, id));
}

export interface LandingSessionRow {
  visitorId: string;
  packId: string;
  email: string;
}

export async function findSession(
  db: Db,
  idHashes: readonly string[],
  packId: string,
  now: number,
): Promise<LandingSessionRow | null> {
  if (idHashes.length === 0) return null;
  const [row] = await db
    .select({
      visitorId: landingSessions.visitorId,
      packId: landingSessions.packId,
      email: landingVisitors.email,
    })
    .from(landingSessions)
    .innerJoin(landingVisitors, eq(landingVisitors.id, landingSessions.visitorId))
    .where(
      and(
        inArray(landingSessions.idHash, [...idHashes]),
        eq(landingSessions.packId, packId),
        eq(landingVisitors.packId, packId),
        sql`${landingSessions.expiresAt} > ${now}`,
      ),
    )
    .limit(1);
  return row ?? null;
}

/** The latest choice for the current policy, or null when this visitor has none. */
export async function latestAnalytics(
  db: Db,
  visitorId: string,
  policyVersion: string = LANDING_CONSENT_POLICY_VERSION,
): Promise<boolean | null> {
  const rows = await db.all<{ analytics: number | boolean | null }>(sql`
    SELECT analytics AS analytics FROM landing_consents
    WHERE visitor_id = ${visitorId} AND policy_version = ${policyVersion}
    ORDER BY decided_at DESC, rowid DESC
    LIMIT 1
  `);
  const value = rows[0]?.analytics;
  if (value === undefined || value === null) return null;
  return value === true || value === 1;
}

export interface RecordedConsent {
  visitorId: string;
}

/**
 * Stores the choice. Does not store a visit. A repeated email on the same pack reuses the visitor.
 */
export async function recordConsent(
  db: Db,
  input: {
    visitorId: string;
    consentId: string;
    sessionHash: string;
    packId: string;
    email: string;
    analytics: boolean;
    policyVersion: string;
    at: number;
    expiresAt: number;
  },
): Promise<RecordedConsent> {
  let visitorId = input.visitorId;
  const [existing] = await db
    .select({ id: landingVisitors.id })
    .from(landingVisitors)
    .where(and(eq(landingVisitors.packId, input.packId), eq(landingVisitors.email, input.email)))
    .limit(1);
  if (existing) {
    visitorId = existing.id;
  } else {
    try {
      await db.insert(landingVisitors).values({
        id: visitorId,
        packId: input.packId,
        email: input.email,
        createdAt: input.at,
      });
    } catch (err) {
      if (!isUniqueViolation(err)) throw err;
      const [again] = await db
        .select({ id: landingVisitors.id })
        .from(landingVisitors)
        .where(
          and(eq(landingVisitors.packId, input.packId), eq(landingVisitors.email, input.email)),
        )
        .limit(1);
      if (!again) throw err;
      visitorId = again.id;
    }
  }
  await db.insert(landingConsents).values({
    id: input.consentId,
    visitorId,
    analytics: input.analytics,
    policyVersion: input.policyVersion,
    decidedAt: input.at,
  });
  await db.insert(landingSessions).values({
    idHash: input.sessionHash,
    visitorId,
    packId: input.packId,
    expiresAt: input.expiresAt,
    createdAt: input.at,
  });
  return { visitorId };
}

export interface StoredLandingView {
  id: string;
  packId: string;
  visitorId: string;
  occurredAt: number;
}

/**
 * Inserts one visit only when the latest choice for the policy is allow, the pack is published,
 * and the visitor belongs to that pack. A refusal inserts nothing (`null`).
 */
export async function recordView(
  db: Db,
  input: StoredLandingView & { policyVersion: string },
): Promise<StoredLandingView | null> {
  const result = await db.run(sql`
    INSERT INTO landing_view_events (id, pack_id, visitor_id, occurred_at)
    SELECT ${input.id}, ${input.packId}, ${input.visitorId}, ${input.occurredAt}
    WHERE (
      SELECT analytics FROM landing_consents
      WHERE visitor_id = ${input.visitorId} AND policy_version = ${input.policyVersion}
      ORDER BY decided_at DESC, rowid DESC
      LIMIT 1
    ) = 1
    AND EXISTS (
      SELECT 1 FROM landing_packs WHERE id = ${input.packId} AND status = 'published'
    )
    AND EXISTS (
      SELECT 1 FROM landing_visitors
      WHERE id = ${input.visitorId} AND pack_id = ${input.packId}
    )
  `);
  if (result.meta.changes !== 1) return null;
  return {
    id: input.id,
    packId: input.packId,
    visitorId: input.visitorId,
    occurredAt: input.occurredAt,
  };
}

export interface StaffLandingView extends StoredLandingView {
  email: string;
}

/** Visits for one pack, newest first. The email is the visitor they named. No totals. */
export async function listViews(db: Db, packId: string): Promise<StaffLandingView[]> {
  return db
    .select({
      id: landingViewEvents.id,
      packId: landingViewEvents.packId,
      visitorId: landingViewEvents.visitorId,
      occurredAt: landingViewEvents.occurredAt,
      email: landingVisitors.email,
    })
    .from(landingViewEvents)
    .innerJoin(landingVisitors, eq(landingVisitors.id, landingViewEvents.visitorId))
    .where(eq(landingViewEvents.packId, packId))
    .orderBy(desc(landingViewEvents.occurredAt), desc(landingViewEvents.id));
}
