import {
  hasSection,
  newId,
  SECTIONS,
  UPLOAD_TENANT_ID,
  type FactDraft,
  type Section,
} from '@vision/core';
import { and, asc, desc, eq, inArray, lt, sql } from 'drizzle-orm';
import type { Db } from '../client.js';
import { isUniqueViolation } from '../errors.js';
import { companyFactRevisions, companyFacts, users } from '../schema.js';
import { auditInsert, auditInsertIf, type AuditEntry } from './audit.js';

export type FactRow = typeof companyFacts.$inferSelect;

export interface FactScope {
  /** True when the caller holds platform admin. */
  admin: boolean;
  sections: readonly string[];
}

const TENANT = UPLOAD_TENANT_ID;

function visible(scope: FactScope) {
  if (scope.admin) return undefined;
  const owned = scope.sections.filter((section): section is Section =>
    hasSection(SECTIONS, section),
  );
  if (owned.length === 0) return sql`0 = 1`;
  return inArray(companyFacts.ownerSection, owned);
}

export async function listFacts(db: Db, scope: FactScope): Promise<FactRow[]> {
  return db
    .select()
    .from(companyFacts)
    .where(and(eq(companyFacts.tenantId, TENANT), visible(scope)))
    .orderBy(asc(companyFacts.company), asc(companyFacts.kind), asc(companyFacts.subject));
}

export async function listOverdue(db: Db, scope: FactScope, now: number): Promise<FactRow[]> {
  return db
    .select()
    .from(companyFacts)
    .where(
      and(eq(companyFacts.tenantId, TENANT), lt(companyFacts.reviewDueAt, now), visible(scope)),
    )
    .orderBy(asc(companyFacts.reviewDueAt), asc(companyFacts.subject));
}

/** Any tenant-local fact. The route answers 404 when the caller cannot manage it. */
export async function findFact(db: Db, id: string): Promise<FactRow | null> {
  const rows = await db
    .select()
    .from(companyFacts)
    .where(and(eq(companyFacts.id, id), eq(companyFacts.tenantId, TENANT)))
    .limit(1);
  return rows[0] ?? null;
}

export interface FactRevisionView {
  previousValue: string;
  changedAt: number;
  changedBy: { id: string; email: string | null };
}

export async function revisionsFor(db: Db, factId: string): Promise<FactRevisionView[]> {
  const rows = await db
    .select({
      previousValue: companyFactRevisions.previousValue,
      changedAt: companyFactRevisions.changedAt,
      changedById: companyFactRevisions.changedBy,
      email: users.email,
    })
    .from(companyFactRevisions)
    .leftJoin(users, eq(users.id, companyFactRevisions.changedBy))
    .where(eq(companyFactRevisions.factId, factId))
    .orderBy(desc(companyFactRevisions.changedAt), desc(companyFactRevisions.id));
  return rows.map((row) => ({
    previousValue: row.previousValue,
    changedAt: row.changedAt,
    changedBy: { id: row.changedById, email: row.email },
  }));
}

export async function insertFact(
  db: Db,
  id: string,
  draft: FactDraft,
  actorId: string,
  at: number,
  audit: AuditEntry,
): Promise<'created' | 'exists'> {
  try {
    await db.batch([
      db.insert(companyFacts).values({
        id,
        tenantId: TENANT,
        company: draft.company,
        kind: draft.kind,
        subject: draft.subject,
        value: draft.value,
        source: draft.source,
        ownerSection: draft.ownerSection,
        verifiedAt: null,
        reviewDueAt: draft.reviewDueAt,
        createdAt: at,
        createdBy: actorId,
        updatedAt: at,
        updatedBy: actorId,
      }),
      auditInsert(db, audit),
    ]);
  } catch (err) {
    if (isUniqueViolation(err)) return 'exists';
    throw err;
  }
  return 'created';
}

export async function updateFact(
  db: Db,
  existing: FactRow,
  next: { value: string; source: string; reviewDueAt: number },
  actorId: string,
  at: number,
  audit: AuditEntry,
): Promise<void> {
  const valueChanged = next.value !== existing.value;
  await db.batch([
    db
      .update(companyFacts)
      .set({
        value: next.value,
        source: next.source,
        reviewDueAt: next.reviewDueAt,
        verifiedAt: valueChanged ? null : existing.verifiedAt,
        updatedAt: at,
        updatedBy: actorId,
      })
      .where(and(eq(companyFacts.id, existing.id), eq(companyFacts.tenantId, TENANT))),
    ...(valueChanged
      ? [
          db.insert(companyFactRevisions).values({
            id: newId(at),
            factId: existing.id,
            previousValue: existing.value,
            changedBy: actorId,
            changedAt: at,
          }),
        ]
      : []),
    auditInsert(db, audit),
  ]);
}

/**
 * Hard delete. One `fact.deleted` audit row and the fact commit together.
 * `company_fact_revisions.fact_id` is ON DELETE CASCADE, so the revisions go with the fact.
 * A fact in another tenant is left in place, and no audit row is written for it.
 */
export async function deleteFact(db: Db, existing: FactRow, audit: AuditEntry): Promise<void> {
  const local = sql`exists (select 1 from company_facts where id = ${existing.id} and tenant_id = ${TENANT})`;
  await db.batch([
    auditInsertIf(db, audit, local),
    db
      .delete(companyFacts)
      .where(and(eq(companyFacts.id, existing.id), eq(companyFacts.tenantId, TENANT))),
  ]);
}

export async function verifyFact(
  db: Db,
  existing: FactRow,
  actorId: string,
  at: number,
  audit: AuditEntry,
): Promise<void> {
  await db.batch([
    db
      .update(companyFacts)
      .set({ verifiedAt: at, updatedAt: at, updatedBy: actorId })
      .where(and(eq(companyFacts.id, existing.id), eq(companyFacts.tenantId, TENANT))),
    auditInsert(db, audit),
  ]);
}
