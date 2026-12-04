import { readUpload } from '@vision/cf/knowledge/upload';
import {
  AppError,
  clipKnowledgePreview,
  DATA_SOURCES,
  enforceKnowledgeUploadLimit,
  ftsMatchQuery,
  KNOWLEDGE_KINDS,
  knowledgeItemPrefix,
  knowledgeOriginalKey,
  knowledgeTextKey,
  newId,
  readObjectBytes,
  passageSpan,
  rrfMerge,
  snippetAround,
  tokenizeQuery,
  UPLOAD_TENANT_ID,
  type DataSource,
  type KnowledgeKind,
  type RateLimiter,
} from '@vision/core';
import { access, knowledge, recordAudit, type KnowledgeRow } from '@vision/db';
import { Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { auditFor } from '../admin-audit.js';
import { attachmentDisposition } from '../content-disposition.js';
import type { AppDeps } from '../deps.js';
import { currentUser } from '../middleware/auth.js';
import type { AppEnv } from '../types.js';
import { idParam } from '../validate.js';

const KINDS: ReadonlySet<string> = new Set(KNOWLEDGE_KINDS);
const LABELS: ReadonlySet<string> = new Set(DATA_SOURCES);

function present(row: KnowledgeRow) {
  return {
    id: row.id,
    ownerId: row.ownerUserId,
    title: row.title,
    kind: row.kind,
    label: row.label,
    confidentiality: row.confidentiality,
    region: row.region,
    client: row.client,
    sector: row.sector,
    year: row.year,
    provenance: {
      adapter: row.adapter,
      tenantId: row.tenantId,
      sourceId: row.sourceId,
      locator: row.locator,
      title: row.title,
      webUrl: row.webUrl,
      author: row.author,
      sourceModifiedAt: row.sourceModifiedAt,
      retrievedAt: row.retrievedAt,
      retrievedBy: row.retrievedBy,
      contentSha256: row.contentSha256,
      rights: row.rights,
      confidentiality: row.confidentiality,
      region: row.region,
    },
  };
}

/** The name stored for an upload. Other adapters have no original file here. */
function uploadFilename(locator: unknown): string | null {
  if (typeof locator !== 'object' || locator === null) return null;
  const record = locator as { adapter?: unknown; filename?: unknown };
  if (record.adapter !== 'upload' || typeof record.filename !== 'string') return null;
  const name = record.filename.trim();
  return name === '' ? null : name;
}

function textField(form: FormData, key: string): string | undefined {
  const value = form.get(key);
  return typeof value === 'string' ? value : undefined;
}

/**
 * The object is the reading that was stored. The chunk join drops line breaks, and the
 * 4000-character preview cuts the rest, including a correction past that point.
 */
async function savedReading(deps: AppDeps, itemId: string): Promise<string> {
  const bytes = await readObjectBytes(deps.storage, knowledgeTextKey(itemId));
  if (!bytes) return knowledge.knowledgeStoredText(deps.db, itemId);
  return new TextDecoder().decode(bytes);
}

function filterKind(value: string | undefined): KnowledgeKind | undefined {
  if (value === undefined || value === '') return undefined;
  if (!KINDS.has(value)) throw new AppError('validation', 'That kind is not available');
  return value as KnowledgeKind;
}

function filterLabel(value: string | undefined): DataSource | undefined {
  if (value === undefined || value === '') return undefined;
  if (!LABELS.has(value)) throw new AppError('validation', 'That label is not available');
  return value as DataSource;
}

/** A failed store must not hide the cleanup error. The log is the error name only. */
function logRollback(err: unknown): void {
  console.error(
    JSON.stringify({
      event: 'knowledge.storage_rollback',
      step: 'objects',
      error: err instanceof Error ? err.name : 'unknown',
    }),
  );
}

/** Removes objects stored under an id that never became a visible row. */
async function deleteStoredObjects(deps: AppDeps, id: string): Promise<void> {
  try {
    await deps.storage.deletePrefix(knowledgeItemPrefix(id));
  } catch (err) {
    logRollback(err);
  }
}

/**
 * Knowledge uploads one staff user may start per minute in one tenant.
 * A local stress run stored all 50 concurrent uploads from one user. Each
 * request can parse a 25 MiB file and write two objects. Twenty is enough
 * for a person to add a small batch, including the knowledge end-to-end
 * file, and the next request waits out the minute rather than an hour.
 */
export const KNOWLEDGE_UPLOADS_PER_MINUTE = 20;
/** Fixed window for `KNOWLEDGE_UPLOADS_PER_MINUTE`, in milliseconds. */
export const KNOWLEDGE_UPLOAD_WINDOW_MS = 60 * 1000;

/** 25 MiB file plus a small multipart envelope. The handler still refuses a file over 25 MiB. */
const KNOWLEDGE_BODY_BYTES = 25 * 1024 * 1024 + 64 * 1024;
const limitKnowledgeBody = bodyLimit({
  maxSize: KNOWLEDGE_BODY_BYTES,
  onError: (c) => c.json({ error: { code: 'validation', message: 'That file is too large' } }, 400),
});

/** Counts one knowledge upload through `RateLimiter.hit`, the limiter's public API. */
async function enforceKnowledgeUploadLimit(limiter: RateLimiter, userId: string): Promise<void> {
  const result = await limiter.hit(
    `knowledge:upload:${UPLOAD_TENANT_ID}:${userId}`,
    KNOWLEDGE_UPLOADS_PER_MINUTE,
    KNOWLEDGE_UPLOAD_WINDOW_MS,
  );
  if (!result.allowed) {
    throw new AppError('rate_limited', 'Too many requests', { retryAfterMs: result.retryAfterMs });
  }
}

/** An actual Admin is the seeded Admin role or the bootstrap account, not a custom platform-admin role. */
async function knowledgeViewer(deps: AppDeps, user: { id: string }) {
  return {
    userId: user.id,
    admin: await access.isActualAdmin(deps.db, user.id, deps.config.secrets.bootstrapAdminEmail),
  };
}

function filterYear(value: string | undefined): number | undefined {
  if (value === undefined || value === '') return undefined;
  if (!/^\d{4}$/.test(value)) throw new AppError('validation', 'That year is not available');
  return Number(value);
}

/** Admin knowledge: upload, list, detail, delete and search. Writes are audited. */
export function adminKnowledgeRoutes(deps: AppDeps): Hono<AppEnv> {
  const app = new Hono<AppEnv>();

  app.post(
    '/api/admin/knowledge/items',
    async (c, next) => {
      await enforceKnowledgeUploadLimit(deps.rateLimiter, currentUser(c).id);
      await next();
    },
    limitKnowledgeBody,
    async (c) => {
      const user = currentUser(c);
      let form: FormData;
      try {
        form = await c.req.formData();
      } catch (err) {
        const error = new AppError('validation', 'A file is required');
        error.cause = err;
        throw error;
      }
      const file = form.get('file');
      if (!(file instanceof File)) throw new AppError('validation', 'A file is required');
      const at = deps.clock.now();
      const draft = await readUpload(
        file,
        {
          title: textField(form, 'title'),
          kind: textField(form, 'kind'),
          label: textField(form, 'label'),
          confidentiality: textField(form, 'confidentiality'),
          region: textField(form, 'region'),
          client: textField(form, 'client'),
          sector: textField(form, 'sector'),
          year: textField(form, 'year'),
          author: textField(form, 'author'),
          webUrl: textField(form, 'webUrl'),
          ocrText: textField(form, 'ocrText'),
          ocrConfidence: textField(form, 'ocrConfidence'),
          ocrPages: textField(form, 'ocrPages'),
          ocrCorrected: textField(form, 'ocrCorrected'),
          ocrLanguage: textField(form, 'ocrLanguage'),
          ocrScript: textField(form, 'ocrScript'),
        },
        user.id,
        at,
      );

      const scope = await knowledgeViewer(deps, user);
      // Hidden bytes are a new item for this caller. A visible item is returned, and only its
      // owner or an actual Admin may replace the stored text.
      const existing = await knowledge.findVisibleKnowledgeBySha(
        deps.db,
        draft.item.provenance.tenantId,
        draft.item.provenance.contentSha256,
        scope,
      );
      if (existing && (scope.admin || existing.ownerUserId === user.id)) {
        const previous = await knowledge.knowledgeStoredText(deps.db, existing.id);
        const nextText = draft.item.text;
        // The object is written first. A failed write leaves the old reading in the database and in storage.
        if (previous !== nextText) {
          await deps.storage.put(knowledgeTextKey(existing.id), nextText, {
            contentType: 'text/plain; charset=utf-8',
          });
        }
        try {
          await knowledge.replaceKnowledgeText(
            deps.db,
            existing,
            {
              id: existing.id,
              versionId: existing.id,
              item: draft.item,
              byteSize: draft.bytes.byteLength,
              mediaType: draft.mediaType,
              actorId: user.id,
              at,
            },
            auditFor(deps, c, {
              action: 'knowledge.update',
              targetType: 'knowledge_item',
              targetId: existing.id,
              at,
            }),
          );
        } catch (err) {
          if (previous !== nextText) {
            try {
              await deps.storage.put(knowledgeTextKey(existing.id), previous, {
                contentType: 'text/plain; charset=utf-8',
              });
            } catch (restoreErr) {
              logRollback('objects', restoreErr);
            }
          }
          throw err instanceof Error ? err : new Error('replace failed');
        }
        const row = await knowledge.findKnowledgeById(deps.db, UPLOAD_TENANT_ID, existing.id, null);
        if (!row) throw new AppError('not_found', 'Knowledge item not found');
        return c.json({ created: false, item: present(row) }, 200);
      }
      if (existing) return c.json({ created: false, item: present(existing) }, 200);

      const id = newId(at);
      const versionId = newId(at + 1);
      try {
        await deps.storage.put(knowledgeOriginalKey(id), draft.bytes, {
          contentType: draft.mediaType,
        });
        await deps.storage.put(knowledgeTextKey(id), draft.item.text, {
          contentType: 'text/plain; charset=utf-8',
        });
      } catch (err) {
        await deleteStoredObjects(deps, id);
        throw err instanceof Error ? err : new Error('storage failed');
      }
      let outcome: 'created' | 'exists';
      try {
        outcome = await knowledge.insertKnowledgeItem(
          deps.db,
          {
            id,
            versionId,
            item: draft.item,
            byteSize: draft.bytes.byteLength,
            mediaType: draft.mediaType,
            actorId: user.id,
            at,
          },
          auditFor(deps, c, {
            action: 'knowledge.create',
            targetType: 'knowledge_item',
            targetId: id,
            metadata: {
              kind: draft.item.kind,
              label: draft.item.label,
              bytes: draft.bytes.byteLength,
              mediaType: draft.mediaType,
              sha256: draft.item.provenance.contentSha256,
            },
            at,
          }),
        );
      } catch (err) {
        await deleteStoredObjects(deps, id);
        throw err instanceof Error ? err : new Error('storage failed');
      }
      if (outcome !== 'created') await deleteStoredObjects(deps, id);
      const row =
        outcome === 'created'
          ? await knowledge.findKnowledgeById(deps.db, UPLOAD_TENANT_ID, id)
          : await knowledge.findVisibleKnowledgeBySha(
              deps.db,
              UPLOAD_TENANT_ID,
              draft.item.provenance.contentSha256,
              scope,
            );
      if (!row) throw new AppError('not_found', 'Knowledge item not found');
      return c.json(
        { created: outcome === 'created', item: present(row) },
        outcome === 'created' ? 201 : 200,
      );
    },
  );

  app.get('/api/admin/knowledge/items', async (c) => {
    currentUser(c);
    const items = await knowledge.listKnowledge(
      deps.db,
      UPLOAD_TENANT_ID,
      await knowledgeViewer(deps, currentUser(c)),
    );
    return c.json({ items: items.map(present) });
  });

  app.get('/api/admin/knowledge/search', async (c) => {
    currentUser(c);
    const q = c.req.query('q') ?? '';
    const regionQuery = c.req.query('region') ?? '';
    if (q.length > 200) throw new AppError('validation', 'That query is too long');
    if (regionQuery.length > 80) throw new AppError('validation', 'That region is too long');
    const kind = filterKind(c.req.query('kind'));
    const label = filterLabel(c.req.query('label'));
    const region = regionQuery;
    const year = filterYear(c.req.query('year'));
    const hits = await knowledge.searchKnowledge(
      deps.db,
      UPLOAD_TENANT_ID,
      {
        match: ftsMatchQuery(q),
        ...(kind === undefined ? {} : { kind }),
        ...(label === undefined ? {} : { label }),
        ...(region ? { region } : {}),
        ...(year === undefined ? {} : { year }),
      },
      await knowledgeViewer(deps, currentUser(c)),
    );
    const terms = tokenizeQuery(q);
    const byChunk = new Map(hits.map((hit) => [hit.chunkId, hit]));
    const ranked = rrfMerge([hits.map((hit) => hit.chunkId)]).flatMap(({ id }) => {
      const hit = byChunk.get(id);
      if (!hit) return [];
      const span = passageSpan(hit.text, terms);
      const item = present(hit.item);
      return [
        {
          item,
          snippet: snippetAround(hit.text, terms),
          text: hit.text.slice(span.start, span.end),
          location: {
            itemId: hit.item.id,
            chunkId: hit.chunkId,
            start: span.start,
            end: span.end,
            provenance: item.provenance,
          },
        },
      ];
    });
    return c.json({ hits: ranked });
  });

  app.get('/api/admin/knowledge/items/:id', async (c) => {
    currentUser(c);
    const row = await knowledge.findKnowledgeById(
      deps.db,
      UPLOAD_TENANT_ID,
      idParam(c, 'id'),
      await knowledgeViewer(deps, currentUser(c)),
    );
    if (!row) throw new AppError('not_found', 'Knowledge item not found');
    const preview = clipKnowledgePreview(await savedReading(deps, row.id));
    return c.json({
      item: present(row),
      preview: preview.text,
      previewTruncated: preview.truncated,
    });
  });

  app.get('/api/admin/knowledge/items/:id/file', async (c) => {
    const user = currentUser(c);
    const id = idParam(c, 'id');
    const row = await knowledge.findKnowledgeById(
      deps.db,
      UPLOAD_TENANT_ID,
      id,
      await knowledgeViewer(deps, user),
    );
    if (!row) throw new AppError('not_found', 'Knowledge item not found');
    const filename = uploadFilename(row.locator);
    if (!filename) throw new AppError('not_found', 'Knowledge item not found');
    const object = await deps.storage.get(knowledgeOriginalKey(id));
    if (!object) throw new AppError('not_found', 'Knowledge item not found');
    // Audited before any byte is sent. The filename stays out of the audit entry.
    await recordAudit(
      deps.db,
      auditFor(deps, c, {
        action: 'knowledge.download',
        targetType: 'knowledge_item',
        targetId: id,
        metadata: { size: object.size },
      }),
    );
    return new Response(object.body, {
      headers: {
        // A download, never a rendered page. The stored type is not echoed.
        'Content-Type': 'application/octet-stream',
        'Content-Length': String(object.size),
        'Content-Disposition': attachmentDisposition(filename),
        'Cache-Control': 'private, no-store',
      },
    });
  });

  app.delete('/api/admin/knowledge/items/:id', async (c) => {
    const user = currentUser(c);
    const id = idParam(c, 'id');
    const at = deps.clock.now();
    // The same lookup as get. A hidden item and a missing id are both absent, so the
    // status does not say which one it was. A visible item the caller does not own stays forbidden.
    const scope = await knowledgeViewer(deps, user);
    const existing = await knowledge.findKnowledgeById(deps.db, UPLOAD_TENANT_ID, id, scope);
    if (!existing) throw new AppError('not_found', 'Knowledge item not found');
    if (!scope.admin && existing.ownerUserId !== user.id) {
      throw new AppError('forbidden', 'Admin access required');
    }
    // Objects first. A failed delete leaves the row, so the same request can be retried.
    await deps.storage.deletePrefix(knowledgeItemPrefix(id));
    const removed = await knowledge.deleteKnowledgeItem(
      deps.db,
      UPLOAD_TENANT_ID,
      id,
      auditFor(deps, c, {
        action: 'knowledge.delete',
        targetType: 'knowledge_item',
        targetId: id,
        at,
      }),
      null,
    );
    if (removed !== 'deleted') throw new AppError('not_found', 'Knowledge item not found');
    return c.body(null, 204);
  });

  return app;
}
