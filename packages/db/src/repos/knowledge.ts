import {
  AppError,
  chunkDocument,
  isOwnerOnlyConfidentiality,
  MAX_KNOWLEDGE_CHUNKS,
  type Confidentiality,
  type DataSource,
  type KnowledgeItem,
  type KnowledgeKind,
  UPLOAD_SOURCE_ID,
  UPLOAD_TENANT_ID,
} from '@vision/core';
import { and, asc, desc, eq, sql } from 'drizzle-orm';
import type { Db } from '../client.js';
import { isUniqueViolation } from '../errors.js';
import {
  itemVersions,
  knowledgeChunks,
  knowledgeDrafts,
  knowledgeSources,
  sourceItems,
} from '../schema.js';
import { auditInsert, type AuditEntry } from './audit.js';

export type KnowledgeRow = typeof sourceItems.$inferSelect;

const SOURCE_NAME = 'Upload';

/** Who is asking. An admin sees every item. Anyone else does not see owner-only items they do not own. */
export interface KnowledgeScope {
  userId: string;
  admin: boolean;
}

/** `internal` and `confidential` match `isOwnerOnlyConfidentiality`. */
function scopeSql(scope: KnowledgeScope | null) {
  if (!scope || scope.admin) return sql`1 = 1`;
  return sql`(i.confidentiality NOT IN ('internal', 'confidential') OR i.owner_user_id = ${scope.userId})`;
}

function ensureUploadSource(db: Db, actorId: string, at: number) {
  return db
    .insert(knowledgeSources)
    .values({
      id: UPLOAD_SOURCE_ID,
      tenantId: UPLOAD_TENANT_ID,
      adapter: 'upload',
      name: SOURCE_NAME,
      createdAt: at,
      createdBy: actorId,
    })
    .onConflictDoNothing({ target: knowledgeSources.id });
}

/**
 * A matching item the caller is allowed to see. Their own row wins when several copies exist.
 * A hidden internal item is not returned, so the caller can store their own copy.
 */
export async function findVisibleKnowledgeBySha(
  db: Db,
  tenantId: string,
  contentSha256: string,
  scope: KnowledgeScope,
): Promise<KnowledgeRow | null> {
  const rows = await db
    .select()
    .from(sourceItems)
    .where(and(eq(sourceItems.tenantId, tenantId), eq(sourceItems.contentSha256, contentSha256)));
  const visible = rows.filter(
    (row) =>
      scope.admin ||
      !isOwnerOnlyConfidentiality(row.confidentiality) ||
      row.ownerUserId === scope.userId,
  );
  return visible.find((row) => row.ownerUserId === scope.userId) ?? visible[0] ?? null;
}

export async function findKnowledgeById(
  db: Db,
  tenantId: string,
  id: string,
  scope: KnowledgeScope | null = null,
): Promise<KnowledgeRow | null> {
  const rows = await db
    .select()
    .from(sourceItems)
    .where(
      and(
        eq(sourceItems.tenantId, tenantId),
        eq(sourceItems.id, id),
        scope && !scope.admin
          ? sql`(${sourceItems.confidentiality} NOT IN ('internal', 'confidential') OR ${sourceItems.ownerUserId} = ${scope.userId})`
          : undefined,
      ),
    )
    .limit(1);
  return rows[0] ?? null;
}

export async function listKnowledge(
  db: Db,
  tenantId: string,
  scope: KnowledgeScope,
): Promise<KnowledgeRow[]> {
  return db
    .select()
    .from(sourceItems)
    .where(
      and(
        eq(sourceItems.tenantId, tenantId),
        scope.admin
          ? undefined
          : sql`(${sourceItems.confidentiality} NOT IN ('internal', 'confidential') OR ${sourceItems.ownerUserId} = ${scope.userId})`,
      ),
    )
    .orderBy(desc(sourceItems.retrievedAt), desc(sourceItems.id));
}

/** The extracted text, chunks in order, capped so a detail response stays small. */
export async function knowledgePreview(db: Db, itemId: string): Promise<string> {
  const chunks = await db
    .select({ text: knowledgeChunks.text })
    .from(knowledgeChunks)
    .where(eq(knowledgeChunks.itemId, itemId))
    .orderBy(asc(knowledgeChunks.ordinal));
  return chunks
    .map((chunk) => chunk.text)
    .join('\n\n')
    .slice(0, 4000);
}

export interface NewKnowledgeItem {
  id: string;
  versionId: string;
  item: KnowledgeItem;
  byteSize: number;
  mediaType: string;
  actorId: string;
  at: number;
}

/**
 * Inserts the item, its first version and its chunks, with the audit row, in one batch.
 * The same owner and the same bytes insert nothing and resolve `'exists'`.
 * Another owner's copy of those bytes is a different item.
 */
export async function insertKnowledgeItem(
  db: Db,
  input: NewKnowledgeItem,
  audit: AuditEntry,
): Promise<'created' | 'exists'> {
  const { item } = input;
  const existing = await db
    .select()
    .from(sourceItems)
    .where(
      and(
        eq(sourceItems.tenantId, item.provenance.tenantId),
        eq(sourceItems.ownerUserId, input.actorId),
        eq(sourceItems.contentSha256, item.provenance.contentSha256),
      ),
    )
    .limit(1);
  if (existing[0]) return 'exists';

  const chunks = chunkDocument(input.versionId, item.text);
  if (chunks.length > MAX_KNOWLEDGE_CHUNKS) {
    throw new AppError('validation', 'That file is too large');
  }
  try {
    await db.batch([
      ensureUploadSource(db, input.actorId, input.at),
      db.insert(sourceItems).values({
        id: input.id,
        tenantId: item.provenance.tenantId,
        sourceId: UPLOAD_SOURCE_ID,
        adapter: item.provenance.adapter,
        kind: item.kind,
        label: item.label,
        confidentiality: item.provenance.confidentiality,
        region: item.provenance.region,
        client: item.client,
        sector: item.sector,
        year: item.year,
        locator: item.provenance.locator,
        title: item.provenance.title,
        webUrl: item.provenance.webUrl,
        author: item.provenance.author,
        sourceModifiedAt: item.provenance.sourceModifiedAt,
        retrievedAt: item.provenance.retrievedAt,
        retrievedBy: item.provenance.retrievedBy,
        ownerUserId: input.actorId,
        contentSha256: item.provenance.contentSha256,
        rights: item.provenance.rights,
        createdAt: input.at,
        updatedAt: input.at,
      }),
      db.insert(itemVersions).values({
        id: input.versionId,
        tenantId: item.provenance.tenantId,
        itemId: input.id,
        contentSha256: item.provenance.contentSha256,
        byteSize: input.byteSize,
        mediaType: input.mediaType,
        createdAt: input.at,
        retrievedAt: item.provenance.retrievedAt,
        retrievedBy: input.actorId,
      }),
      ...chunks.map((chunk) =>
        db.insert(knowledgeChunks).values({
          id: chunk.id,
          tenantId: item.provenance.tenantId,
          itemId: input.id,
          versionId: input.versionId,
          ordinal: chunk.index,
          heading: chunk.heading,
          text: chunk.text,
          tokenCount: chunk.tokens,
        }),
      ),
      auditInsert(db, audit),
    ]);
  } catch (err) {
    if (isUniqueViolation(err)) return 'exists';
    throw err;
  }
  return 'created';
}

export interface KnowledgeSearch {
  /** An FTS5 MATCH expression from `ftsMatchQuery`, or null to filter without a query. */
  match: string | null;
  kind?: KnowledgeKind;
  label?: DataSource;
  region?: string;
  year?: number;
}

export interface KnowledgeHit {
  item: KnowledgeRow;
  chunkId: string;
  text: string;
}

function filters(tenantId: string, query: KnowledgeSearch, scope: KnowledgeScope) {
  const parts = [sql`i.tenant_id = ${tenantId}`, scopeSql(scope)];
  if (query.kind) parts.push(sql`i.kind = ${query.kind}`);
  if (query.label) parts.push(sql`i.label = ${query.label}`);
  if (query.region) parts.push(sql`i.region = ${query.region}`);
  if (query.year !== undefined) parts.push(sql`i.year = ${query.year}`);
  return sql.join(parts, sql` AND `);
}

const ITEM_COLUMNS = sql`i.id, i.tenant_id AS tenantId, i.source_id AS sourceId, i.adapter, i.kind, i.label,
  i.confidentiality, i.region, i.client, i.sector, i.year, i.locator, i.title, i.web_url AS webUrl,
  i.author, i.source_modified_at AS sourceModifiedAt, i.retrieved_at AS retrievedAt, i.retrieved_by AS retrievedBy,
  i.content_sha256 AS contentSha256, i.owner_user_id AS ownerUserId, i.rights, i.created_at AS createdAt, i.updated_at AS updatedAt`;

interface RawHit extends KnowledgeRow {
  chunkId: string | null;
  text: string | null;
}

function parsed(row: RawHit): KnowledgeHit | null {
  if (row.text === null || row.chunkId === null) return null;
  const { text, chunkId, ...item } = row;
  return {
    text,
    chunkId,
    item: {
      ...item,
      locator: typeof item.locator === 'string' ? JSON.parse(item.locator) : item.locator,
      rights: typeof item.rights === 'string' ? JSON.parse(item.rights) : item.rights,
    },
  };
}

/** Full-text hits in bm25 order, or the newest items when there is no query. One row per chunk. */
export async function searchKnowledge(
  db: Db,
  tenantId: string,
  query: KnowledgeSearch,
  scope: KnowledgeScope,
): Promise<KnowledgeHit[]> {
  const where = filters(tenantId, query, scope);
  const rows =
    query.match === null
      ? await db.all<RawHit>(sql`
          SELECT ${ITEM_COLUMNS}, c.id AS chunkId, c.text AS text
          FROM source_items i
          JOIN knowledge_chunks c ON c.item_id = i.id
            AND c.ordinal = (SELECT MIN(ordinal) FROM knowledge_chunks WHERE item_id = i.id)
          WHERE ${where}
          ORDER BY i.retrieved_at DESC, i.id
          LIMIT 40`)
      : await db.all<RawHit>(sql`
          SELECT ${ITEM_COLUMNS}, c.id AS chunkId, c.text AS text
          FROM knowledge_fts
          JOIN knowledge_chunks c ON c.rowid = knowledge_fts.rowid
          JOIN source_items i ON i.id = c.item_id
          WHERE knowledge_fts MATCH ${query.match} AND ${where}
          ORDER BY bm25(knowledge_fts), c.id
          LIMIT 40`);
  return rows.flatMap((row) => {
    const hit = parsed(row);
    return hit ? [hit] : [];
  });
}

/**
 * Deletes the item, its versions and its chunks (the FTS triggers drop the index rows).
 * Stored objects are removed by the caller first, so a failed object delete can be retried.
 */
export async function deleteKnowledgeItem(
  db: Db,
  tenantId: string,
  id: string,
  audit: AuditEntry,
  scope: KnowledgeScope | null = null,
): Promise<'deleted' | 'missing' | 'forbidden'> {
  const existing = await findKnowledgeById(db, tenantId, id, null);
  if (!existing) return 'missing';
  if (scope && !scope.admin && existing.ownerUserId !== scope.userId) return 'forbidden';
  await db.batch([
    db.delete(knowledgeChunks).where(eq(knowledgeChunks.itemId, id)),
    db.delete(itemVersions).where(eq(itemVersions.itemId, id)),
    db.delete(sourceItems).where(and(eq(sourceItems.id, id), eq(sourceItems.tenantId, tenantId))),
    auditInsert(db, audit),
  ]);
  return 'deleted';
}

/** Replaces the stored text when the same bytes are uploaded with a corrected reading. */
export async function replaceKnowledgeText(
  db: Db,
  existing: KnowledgeRow,
  input: NewKnowledgeItem,
  audit: AuditEntry,
): Promise<'same' | 'updated'> {
  const current = await db
    .select({ text: knowledgeChunks.text })
    .from(knowledgeChunks)
    .where(eq(knowledgeChunks.itemId, existing.id))
    .orderBy(asc(knowledgeChunks.ordinal));
  const stored = current.map((chunk) => chunk.text).join('\n\n');
  if (stored === input.item.text) return 'same';
  const version = await db
    .select({ id: itemVersions.id })
    .from(itemVersions)
    .where(eq(itemVersions.itemId, existing.id))
    .limit(1);
  const versionId = version[0]?.id ?? input.versionId;
  const chunks = chunkDocument(versionId, input.item.text);
  if (chunks.length > MAX_KNOWLEDGE_CHUNKS) {
    throw new AppError('validation', 'That file is too large');
  }
  await db.batch([
    db.delete(knowledgeChunks).where(eq(knowledgeChunks.itemId, existing.id)),
    ...chunks.map((chunk) =>
      db.insert(knowledgeChunks).values({
        id: chunk.id,
        tenantId: existing.tenantId,
        itemId: existing.id,
        versionId,
        ordinal: chunk.index,
        heading: chunk.heading,
        text: chunk.text,
        tokenCount: chunk.tokens,
      }),
    ),
    db
      .update(sourceItems)
      .set({ locator: input.item.provenance.locator, updatedAt: input.at })
      .where(and(eq(sourceItems.id, existing.id), eq(sourceItems.tenantId, existing.tenantId))),
    auditInsert(db, audit),
  ]);
  return 'updated';
}

export type KnowledgeDraftRow = typeof knowledgeDrafts.$inferSelect;

export interface NewKnowledgeDraft {
  id: string;
  tenantId: string;
  ownerUserId: string;
  filename: string;
  mediaType: string;
  byteSize: number;
  contentSha256: string;
  ocrText: string;
  ocrRecognized: string;
  ocrConfidence: number;
  ocrPages: string;
  ocrLanguage: string | null;
  ocrScript: string | null;
  at: number;
}

export async function insertKnowledgeDraft(db: Db, input: NewKnowledgeDraft): Promise<void> {
  await db.insert(knowledgeDrafts).values({
    id: input.id,
    tenantId: input.tenantId,
    ownerUserId: input.ownerUserId,
    filename: input.filename,
    mediaType: input.mediaType,
    byteSize: input.byteSize,
    contentSha256: input.contentSha256,
    ocrText: input.ocrText,
    ocrRecognized: input.ocrRecognized,
    ocrConfidence: input.ocrConfidence,
    ocrPages: input.ocrPages,
    ocrLanguage: input.ocrLanguage,
    ocrScript: input.ocrScript,
    createdAt: input.at,
    updatedAt: input.at,
  });
}

export async function listKnowledgeDrafts(
  db: Db,
  tenantId: string,
  ownerUserId: string,
): Promise<KnowledgeDraftRow[]> {
  return db
    .select()
    .from(knowledgeDrafts)
    .where(
      and(eq(knowledgeDrafts.tenantId, tenantId), eq(knowledgeDrafts.ownerUserId, ownerUserId)),
    )
    .orderBy(desc(knowledgeDrafts.createdAt), desc(knowledgeDrafts.id));
}

export async function findKnowledgeDraft(
  db: Db,
  tenantId: string,
  id: string,
  ownerUserId: string,
): Promise<KnowledgeDraftRow | null> {
  const rows = await db
    .select()
    .from(knowledgeDrafts)
    .where(
      and(
        eq(knowledgeDrafts.tenantId, tenantId),
        eq(knowledgeDrafts.id, id),
        eq(knowledgeDrafts.ownerUserId, ownerUserId),
      ),
    )
    .limit(1);
  return rows[0] ?? null;
}

export async function updateKnowledgeDraftText(
  db: Db,
  tenantId: string,
  id: string,
  ownerUserId: string,
  text: string,
  at: number,
): Promise<boolean> {
  const result = await db
    .update(knowledgeDrafts)
    .set({ ocrText: text, updatedAt: at })
    .where(
      and(
        eq(knowledgeDrafts.tenantId, tenantId),
        eq(knowledgeDrafts.id, id),
        eq(knowledgeDrafts.ownerUserId, ownerUserId),
      ),
    );
  return (result.meta?.changes ?? 0) > 0;
}

export async function updateKnowledgeConfidentiality(
  db: Db,
  tenantId: string,
  id: string,
  confidentiality: Confidentiality,
  audit: AuditEntry,
): Promise<'updated' | 'same' | 'missing'> {
  const existing = await findKnowledgeById(db, tenantId, id, null);
  if (!existing) return 'missing';
  if (existing.confidentiality === confidentiality) return 'same';
  await db.batch([
    db
      .update(sourceItems)
      .set({ confidentiality, updatedAt: audit.at })
      .where(and(eq(sourceItems.id, id), eq(sourceItems.tenantId, tenantId))),
    auditInsert(db, audit),
  ]);
  return 'updated';
}

export async function deleteKnowledgeDraft(
  db: Db,
  tenantId: string,
  id: string,
  ownerUserId: string,
): Promise<void> {
  await db
    .delete(knowledgeDrafts)
    .where(
      and(
        eq(knowledgeDrafts.tenantId, tenantId),
        eq(knowledgeDrafts.id, id),
        eq(knowledgeDrafts.ownerUserId, ownerUserId),
      ),
    );
}
