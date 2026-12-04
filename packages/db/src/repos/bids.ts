import {
  coverage,
  newId,
  PROPOSAL_TEMPLATE_ID,
  PROPOSAL_TEMPLATE_VERSION,
  UPLOAD_TENANT_ID,
  type Citation,
  type FactCompany,
  type FilledField,
} from '@vision/core';
import { and, asc, desc, eq, inArray, sql } from 'drizzle-orm';
import type { Db } from '../client.js';
import { bidAssets, bidFields, bidReviews, bids, bidShares } from '../schema.js';
import { auditInsert, auditInsertIf, type AuditEntry } from './audit.js';

const TENANT = UPLOAD_TENANT_ID;
/** D1 allows 100 bound parameters per statement: id-list reads stay well below that. */
const IN_SLICE = 50;

export type BidRow = typeof bids.$inferSelect;
export type BidFieldRow = typeof bidFields.$inferSelect;
export type BidAssetRow = typeof bidAssets.$inferSelect;

export async function listBids(db: Db): Promise<BidRow[]> {
  return db
    .select()
    .from(bids)
    .where(eq(bids.tenantId, TENANT))
    .orderBy(desc(bids.updatedAt), desc(bids.id));
}

export async function findBid(db: Db, id: string): Promise<BidRow | null> {
  const rows = await db
    .select()
    .from(bids)
    .where(and(eq(bids.id, id), eq(bids.tenantId, TENANT)))
    .limit(1);
  return rows[0] ?? null;
}

export async function fieldsFor(db: Db, bidId: string): Promise<BidFieldRow[]> {
  return db.select().from(bidFields).where(eq(bidFields.bidId, bidId));
}

/** Batched field lookup for multiple bids, grouped by bid id. */
export async function fieldsForBids(
  db: Db,
  bidIds: readonly string[],
): Promise<Map<string, BidFieldRow[]>> {
  const grouped = new Map<string, BidFieldRow[]>();
  const unique = [...new Set(bidIds)];
  for (let i = 0; i < unique.length; i += IN_SLICE) {
    const part = unique.slice(i, i + IN_SLICE);
    const rows = await db.select().from(bidFields).where(inArray(bidFields.bidId, part));
    for (const row of rows) {
      const list = grouped.get(row.bidId);
      if (list) list.push(row);
      else grouped.set(row.bidId, [row]);
    }
  }
  return grouped;
}

export async function assetsFor(db: Db, bidId: string): Promise<BidAssetRow[]> {
  return db
    .select()
    .from(bidAssets)
    .where(eq(bidAssets.bidId, bidId))
    .orderBy(asc(bidAssets.createdAt), asc(bidAssets.id));
}

export async function findAsset(
  db: Db,
  bidId: string,
  assetId: string,
): Promise<BidAssetRow | null> {
  const rows = await db
    .select()
    .from(bidAssets)
    .where(and(eq(bidAssets.bidId, bidId), eq(bidAssets.id, assetId)))
    .limit(1);
  return rows[0] ?? null;
}

export async function findReview(
  db: Db,
  bidId: string,
): Promise<{ reviewedAt: number; reviewedBy: string } | null> {
  const rows = await db.select().from(bidReviews).where(eq(bidReviews.bidId, bidId)).limit(1);
  const row = rows[0];
  if (!row) return null;
  return { reviewedAt: row.reviewedAt, reviewedBy: row.reviewedBy };
}

export async function insertBid(
  db: Db,
  input: {
    id: string;
    title: string;
    company: FactCompany;
    rfpItemId: string | null;
    rfpText: string;
    context: string;
    fields: readonly FilledField[];
    actorId: string;
    at: number;
  },
  audit: AuditEntry,
): Promise<void> {
  await db.batch([
    db.insert(bids).values({
      id: input.id,
      tenantId: TENANT,
      title: input.title,
      company: input.company,
      templateId: PROPOSAL_TEMPLATE_ID,
      templateVersion: PROPOSAL_TEMPLATE_VERSION,
      rfpItemId: input.rfpItemId,
      rfpText: input.rfpText,
      context: input.context,
      createdBy: input.actorId,
      createdAt: input.at,
      updatedAt: input.at,
    }),
    ...input.fields.map((field) =>
      db.insert(bidFields).values({
        bidId: input.id,
        fieldId: field.id,
        status: field.status,
        value: field.value,
        reason: field.reason,
        ownerSection: field.ownerSection,
        rule: field.rule,
        citation: field.citation,
        validatedBy: null,
        validatedAt: null,
      }),
    ),
    auditInsert(db, audit),
  ]);
}

export async function validateField(
  db: Db,
  bidId: string,
  fieldId: string,
  next: { value: string; citation: Citation },
  actorId: string,
  at: number,
  audit: AuditEntry,
): Promise<void> {
  await db.batch([
    db
      .update(bidFields)
      .set({
        status: 'filled',
        value: next.value,
        reason: null,
        citation: next.citation,
        validatedBy: actorId,
        validatedAt: at,
      })
      .where(and(eq(bidFields.bidId, bidId), eq(bidFields.fieldId, fieldId))),
    db.delete(bidReviews).where(eq(bidReviews.bidId, bidId)),
    db.update(bids).set({ updatedAt: at }).where(eq(bids.id, bidId)),
    auditInsert(db, audit),
  ]);
}

export async function insertAsset(
  db: Db,
  input: {
    id: string;
    bidId: string;
    kind: 'image' | 'video';
    name: string;
    mediaType: string;
    byteSize: number;
    actorId: string;
    at: number;
  },
  audit: AuditEntry,
): Promise<void> {
  await db.batch([
    db.insert(bidAssets).values({
      id: input.id,
      bidId: input.bidId,
      kind: input.kind,
      name: input.name,
      mediaType: input.mediaType,
      byteSize: input.byteSize,
      createdBy: input.actorId,
      createdAt: input.at,
    }),
    db.delete(bidReviews).where(eq(bidReviews.bidId, input.bidId)),
    db.update(bids).set({ updatedAt: input.at }).where(eq(bids.id, input.bidId)),
    auditInsert(db, audit),
  ]);
}

export async function deleteAsset(
  db: Db,
  bidId: string,
  assetId: string,
  at: number,
  audit: AuditEntry,
): Promise<boolean> {
  const existing = await findAsset(db, bidId, assetId);
  if (!existing) return false;
  await db.batch([
    db.delete(bidAssets).where(and(eq(bidAssets.bidId, bidId), eq(bidAssets.id, assetId))),
    db.delete(bidReviews).where(eq(bidReviews.bidId, bidId)),
    db.update(bids).set({ updatedAt: at }).where(eq(bids.id, bidId)),
    auditInsert(db, audit),
  ]);
  return true;
}

/** Records the review and the internal link together. A later edit clears the review. */
export async function markReviewed(
  db: Db,
  bidId: string,
  actorId: string,
  at: number,
  reviewAudit: AuditEntry,
  shareAudit: AuditEntry,
): Promise<void> {
  await db.batch([
    db.delete(bidReviews).where(eq(bidReviews.bidId, bidId)),
    db.insert(bidReviews).values({ bidId, reviewedBy: actorId, reviewedAt: at }),
    db.insert(bidShares).values({ id: newId(at), bidId, createdBy: actorId, createdAt: at }),
    auditInsert(db, reviewAudit),
    auditInsert(db, shareAudit),
  ]);
}

export async function insertShare(
  db: Db,
  bidId: string,
  actorId: string,
  at: number,
  audit: AuditEntry,
): Promise<string> {
  const id = newId(at);
  await db.batch([
    db.insert(bidShares).values({ id, bidId, createdBy: actorId, createdAt: at }),
    auditInsert(db, audit),
  ]);
  return id;
}

export function meter(fields: readonly { status: 'filled' | 'empty' }[]) {
  return coverage(fields);
}

/**
 * Hard delete. One `bid.deleted` audit row and the bid commit together.
 * Field and share rows go with the bid through ON DELETE CASCADE.
 * A bid in another tenant is left in place, and no audit row is written for it.
 * Returns false when this call did not remove a row, including a second delete.
 */
export async function deleteBid(db: Db, existing: BidRow, audit: AuditEntry): Promise<boolean> {
  const local = sql`exists (select 1 from bids where id = ${existing.id} and tenant_id = ${TENANT})`;
  const [, removed] = await db.batch([
    auditInsertIf(db, audit, local),
    db.delete(bids).where(and(eq(bids.id, existing.id), eq(bids.tenantId, TENANT))),
  ]);
  const changes = (removed as { meta?: { changes?: number } } | undefined)?.meta?.changes ?? 0;
  return changes > 0;
}
