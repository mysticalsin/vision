import {
  BID_SEND_CONFIRM_TTL_MS,
  coverage,
  newId,
  PROPOSAL_TEMPLATE_ID,
  PROPOSAL_TEMPLATE_VERSION,
  UPLOAD_TENANT_ID,
  type Citation,
  type FactCompany,
  type FilledField,
} from '@vision/core';
import { and, desc, eq, sql } from 'drizzle-orm';
import type { Db } from '../client.js';
import { bidFields, bids, bidSendConfirmations, bidShares } from '../schema.js';
import { auditInsert, auditInsertIf, type AuditEntry } from './audit.js';

const TENANT = UPLOAD_TENANT_ID;

export type BidRow = typeof bids.$inferSelect;
export type BidFieldRow = typeof bidFields.$inferSelect;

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
    db.update(bids).set({ updatedAt: at }).where(eq(bids.id, bidId)),
    auditInsert(db, audit),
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

/**
 * Drops confirmations whose time has passed. Called on write, so no separate job is required.
 * The exact expiry instant is left for the strict `>` check, which refuses it.
 */
async function sweepExpiredConfirmations(db: Db, at: number): Promise<void> {
  await db.delete(bidSendConfirmations).where(sql`${bidSendConfirmations.expiresAt} < ${at}`);
}

function confirmationWhere(input: {
  id: string;
  bidId: string;
  userId: string;
  documentHash: string;
  recipients: string;
  at: number;
}) {
  return and(
    eq(bidSendConfirmations.id, input.id),
    eq(bidSendConfirmations.bidId, input.bidId),
    eq(bidSendConfirmations.userId, input.userId),
    eq(bidSendConfirmations.documentHash, input.documentHash),
    eq(bidSendConfirmations.recipientsHash, input.recipients),
    sql`${bidSendConfirmations.expiresAt} > ${input.at}`,
  );
}

/** Stores one review. The id is the confirmation the send route consumes. `recipients` is a hash. */
export async function insertSendConfirmation(
  db: Db,
  input: {
    bidId: string;
    userId: string;
    documentHash: string;
    recipients: string;
    at: number;
  },
): Promise<string> {
  await sweepExpiredConfirmations(db, input.at);
  const id = newId(input.at);
  await db.insert(bidSendConfirmations).values({
    id,
    bidId: input.bidId,
    userId: input.userId,
    documentHash: input.documentHash,
    recipientsHash: input.recipients,
    expiresAt: input.at + BID_SEND_CONFIRM_TTL_MS,
  });
  return id;
}

/** True when this confirmation would be accepted. It does not remove the row. */
export async function confirmationIsOpen(
  db: Db,
  input: {
    id: string;
    bidId: string;
    userId: string;
    documentHash: string;
    recipients: string;
    at: number;
  },
): Promise<boolean> {
  const rows = await db
    .select({ id: bidSendConfirmations.id })
    .from(bidSendConfirmations)
    .where(confirmationWhere(input))
    .limit(1);
  return rows.length === 1;
}

/**
 * Deletes one confirmation. False when it is missing, expired, already removed,
 * or bound to a different bid, person, document, or recipient list.
 */
export async function consumeSendConfirmation(
  db: Db,
  input: {
    id: string;
    bidId: string;
    userId: string;
    documentHash: string;
    recipients: string;
    at: number;
  },
): Promise<boolean> {
  await sweepExpiredConfirmations(db, input.at);
  const result = await db.delete(bidSendConfirmations).where(confirmationWhere(input));
  const changes = (result as { meta?: { changes?: number } } | undefined)?.meta?.changes ?? 0;
  return changes === 1;
}
