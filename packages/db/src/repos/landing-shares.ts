import { and, asc, desc, eq, inArray, isNull, sql } from 'drizzle-orm';
import type { Db } from '../client.js';
import { isUniqueViolation } from '../errors.js';
import {
  landingDocCodes,
  landingDocOpens,
  landingDocRecipients,
  landingDocSessions,
  landingDocShares,
} from '../schema.js';

export type LandingDocShareRow = typeof landingDocShares.$inferSelect;
export type LandingDocCodeRow = typeof landingDocCodes.$inferSelect;
export type LandingDocSessionRow = typeof landingDocSessions.$inferSelect;

export async function insertShare(
  db: Db,
  input: {
    id: string;
    pageId: string;
    createdBy: string;
    tokenHash: string;
    tokenEnc: string;
    expiresAt: number;
    passwordHash: string | null;
    downloadAllowed: boolean;
    watermarkEnabled: boolean;
    film: string | null;
    anonymized: boolean;
    recipients: readonly string[];
    createdAt: number;
  },
): Promise<void> {
  await db.insert(landingDocShares).values({
    id: input.id,
    pageId: input.pageId,
    createdBy: input.createdBy,
    tokenHash: input.tokenHash,
    tokenEnc: input.tokenEnc,
    expiresAt: input.expiresAt,
    passwordHash: input.passwordHash,
    downloadAllowed: input.downloadAllowed,
    watermarkEnabled: input.watermarkEnabled,
    film: input.film,
    anonymized: input.anonymized,
    revokedAt: null,
    createdAt: input.createdAt,
  });
  if (input.recipients.length > 0) {
    await db
      .insert(landingDocRecipients)
      .values(input.recipients.map((email) => ({ shareId: input.id, email })));
  }
}

export async function listByPage(db: Db, pageId: string): Promise<LandingDocShareRow[]> {
  return db
    .select()
    .from(landingDocShares)
    .where(eq(landingDocShares.pageId, pageId))
    .orderBy(desc(landingDocShares.createdAt));
}

export async function findById(db: Db, id: string): Promise<LandingDocShareRow | null> {
  const [row] = await db
    .select()
    .from(landingDocShares)
    .where(eq(landingDocShares.id, id))
    .limit(1);
  return row ?? null;
}

export async function findByTokenHash(
  db: Db,
  tokenHash: string,
): Promise<LandingDocShareRow | null> {
  const [row] = await db
    .select()
    .from(landingDocShares)
    .where(eq(landingDocShares.tokenHash, tokenHash))
    .limit(1);
  return row ?? null;
}

export async function recipientsOf(db: Db, shareId: string): Promise<string[]> {
  const rows = await db
    .select({ email: landingDocRecipients.email })
    .from(landingDocRecipients)
    .where(eq(landingDocRecipients.shareId, shareId));
  return rows.map((row) => row.email);
}

export async function countOpens(db: Db, shareId: string): Promise<number> {
  const [row] = await db
    .select({ n: sql<number>`count(*)` })
    .from(landingDocOpens)
    .where(eq(landingDocOpens.shareId, shareId));
  return Number(row?.n ?? 0);
}

/** Opens by someone who was not on the recipient list. */
export async function countForwarded(db: Db, shareId: string): Promise<number> {
  const [row] = await db
    .select({ n: sql<number>`count(*)` })
    .from(landingDocOpens)
    .where(and(eq(landingDocOpens.shareId, shareId), eq(landingDocOpens.forwarded, true)));
  return Number(row?.n ?? 0);
}

/** Addresses that opened the document, earliest first. */
export async function listOpens(db: Db, shareId: string): Promise<{ email: string; at: number }[]> {
  return db
    .select({ email: landingDocOpens.email, at: landingDocOpens.createdAt })
    .from(landingDocOpens)
    .where(eq(landingDocOpens.shareId, shareId))
    .orderBy(asc(landingDocOpens.createdAt), asc(landingDocOpens.email));
}

/** D1 allows 100 bound parameters per statement: id-list reads stay well below that. */
const IN_SLICE = 50;

export interface LandingShareOpensSummary {
  opens: number;
  forwarded: number;
  opened: { email: string; at: number }[];
}

/** Batched recipient lookup for multiple document shares, grouped by share id. */
export async function recipientsForShares(
  db: Db,
  shareIds: readonly string[],
): Promise<Map<string, string[]>> {
  const grouped = new Map<string, string[]>();
  const unique = [...new Set(shareIds)];
  for (let i = 0; i < unique.length; i += IN_SLICE) {
    const part = unique.slice(i, i + IN_SLICE);
    const rows = await db
      .select({ shareId: landingDocRecipients.shareId, email: landingDocRecipients.email })
      .from(landingDocRecipients)
      .where(inArray(landingDocRecipients.shareId, part));
    for (const row of rows) {
      const list = grouped.get(row.shareId);
      if (list) list.push(row.email);
      else grouped.set(row.shareId, [row.email]);
    }
  }
  return grouped;
}

/**
 * Batched opens, forwarded count, and ordered opener list for multiple shares in one pass.
 * Ordered by `(share_id, created_at, email)` to hit `idx_landing_doc_opens_share_created`.
 */
export async function opensForShares(
  db: Db,
  shareIds: readonly string[],
): Promise<Map<string, LandingShareOpensSummary>> {
  const grouped = new Map<string, LandingShareOpensSummary>();
  const unique = [...new Set(shareIds)];
  for (let i = 0; i < unique.length; i += IN_SLICE) {
    const part = unique.slice(i, i + IN_SLICE);
    const rows = await db
      .select({
        shareId: landingDocOpens.shareId,
        email: landingDocOpens.email,
        forwarded: landingDocOpens.forwarded,
        at: landingDocOpens.createdAt,
      })
      .from(landingDocOpens)
      .where(inArray(landingDocOpens.shareId, part))
      .orderBy(
        asc(landingDocOpens.shareId),
        asc(landingDocOpens.createdAt),
        asc(landingDocOpens.email),
      );
    for (const row of rows) {
      let summary = grouped.get(row.shareId);
      if (!summary) {
        summary = { opens: 0, forwarded: 0, opened: [] };
        grouped.set(row.shareId, summary);
      }
      summary.opens += 1;
      if (row.forwarded) summary.forwarded += 1;
      summary.opened.push({ email: row.email, at: row.at });
    }
  }
  return grouped;
}

export async function revoke(db: Db, id: string, at: number): Promise<boolean> {
  const updated = await db
    .update(landingDocShares)
    .set({ revokedAt: at })
    .where(and(eq(landingDocShares.id, id), isNull(landingDocShares.revokedAt)))
    .returning({ id: landingDocShares.id });
  return updated.length > 0;
}

export async function replaceCode(
  db: Db,
  input: {
    id: string;
    shareId: string;
    email: string;
    codeHash: string;
    expiresAt: number;
    createdAt: number;
  },
): Promise<void> {
  await db
    .update(landingDocCodes)
    .set({ consumedAt: input.createdAt })
    .where(
      and(
        eq(landingDocCodes.shareId, input.shareId),
        eq(landingDocCodes.email, input.email),
        isNull(landingDocCodes.consumedAt),
      ),
    );
  await db.insert(landingDocCodes).values({
    id: input.id,
    shareId: input.shareId,
    email: input.email,
    codeHash: input.codeHash,
    attempts: 0,
    expiresAt: input.expiresAt,
    consumedAt: null,
    createdAt: input.createdAt,
  });
}

export async function latestCode(
  db: Db,
  shareId: string,
  email: string,
): Promise<LandingDocCodeRow | null> {
  const [row] = await db
    .select()
    .from(landingDocCodes)
    .where(
      and(
        eq(landingDocCodes.shareId, shareId),
        eq(landingDocCodes.email, email),
        isNull(landingDocCodes.consumedAt),
      ),
    )
    .orderBy(desc(landingDocCodes.createdAt))
    .limit(1);
  return row ?? null;
}

/** Counts the attempt and returns the row after the increment. */
export async function bumpCodeAttempt(db: Db, id: string): Promise<LandingDocCodeRow | null> {
  const [row] = await db
    .update(landingDocCodes)
    .set({ attempts: sql`${landingDocCodes.attempts} + 1` })
    .where(and(eq(landingDocCodes.id, id), isNull(landingDocCodes.consumedAt)))
    .returning();
  return row ?? null;
}

export async function consumeCode(db: Db, id: string, at: number): Promise<void> {
  await db.update(landingDocCodes).set({ consumedAt: at }).where(eq(landingDocCodes.id, id));
}

export async function insertSession(
  db: Db,
  input: {
    id: string;
    shareId: string;
    email: string;
    tokenHash: string;
    passwordOk: boolean;
    expiresAt: number;
    createdAt: number;
  },
): Promise<void> {
  await db.insert(landingDocSessions).values({
    id: input.id,
    shareId: input.shareId,
    email: input.email,
    tokenHash: input.tokenHash,
    passwordOk: input.passwordOk,
    passwordAttempts: 0,
    expiresAt: input.expiresAt,
    createdAt: input.createdAt,
  });
}

export async function findSession(db: Db, tokenHash: string): Promise<LandingDocSessionRow | null> {
  const [row] = await db
    .select()
    .from(landingDocSessions)
    .where(eq(landingDocSessions.tokenHash, tokenHash))
    .limit(1);
  return row ?? null;
}

export async function bumpPasswordAttempt(db: Db, id: string): Promise<number> {
  const [row] = await db
    .update(landingDocSessions)
    .set({ passwordAttempts: sql`${landingDocSessions.passwordAttempts} + 1` })
    .where(eq(landingDocSessions.id, id))
    .returning({ n: landingDocSessions.passwordAttempts });
  return Number(row?.n ?? 0);
}

export async function markPasswordOk(db: Db, id: string): Promise<void> {
  await db
    .update(landingDocSessions)
    .set({ passwordOk: true })
    .where(eq(landingDocSessions.id, id));
}

/** The first view for this address. A repeat view returns 'exists'. */
export async function recordOpen(
  db: Db,
  input: { id: string; shareId: string; email: string; forwarded: boolean; createdAt: number },
): Promise<'new' | 'exists'> {
  try {
    await db.insert(landingDocOpens).values({
      id: input.id,
      shareId: input.shareId,
      email: input.email,
      forwarded: input.forwarded,
      createdAt: input.createdAt,
    });
    return 'new';
  } catch (err) {
    if (isUniqueViolation(err)) return 'exists';
    throw err;
  }
}
