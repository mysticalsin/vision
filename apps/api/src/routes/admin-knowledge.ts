import { readUpload } from '@vision/cf/knowledge/upload';
import {
  AppError,
  DATA_SOURCES,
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
} from '@vision/core';
import { access, knowledge, type KnowledgeRow } from '@vision/db';
import { Hono } from 'hono';
import { auditFor } from '../admin-audit.js';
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
function logRollback(step: 'row' | 'objects', err: unknown): void {
  console.error(
    JSON.stringify({
      event: 'knowledge.storage_rollback',
      step,
      error: err instanceof Error ? err.name : 'unknown',
    }),
  );
}

async function rollbackAfterFailedStore(deps: AppDeps, id: string, at: number): Promise<void> {
  try {
    await knowledge.deleteKnowledgeItem(deps.db, UPLOAD_TENANT_ID, id, {
      actorType: 'system',
      action: 'knowledge.delete',
      targetType: 'knowledge_item',
      targetId: id,
      at,
    });
  } catch (err) {
    logRollback('row', err);
  }
  try {
    await deps.storage.deletePrefix(knowledgeItemPrefix(id));
  } catch (err) {
    logRollback('objects', err);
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

  app.post('/api/admin/knowledge/items', async (c) => {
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
    const outcome = await knowledge.insertKnowledgeItem(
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
    if (outcome === 'created') {
      try {
        await deps.storage.put(knowledgeOriginalKey(id), draft.bytes, {
          contentType: draft.mediaType,
        });
        await deps.storage.put(knowledgeTextKey(id), draft.item.text, {
          contentType: 'text/plain; charset=utf-8',
        });
      } catch (err) {
        await rollbackAfterFailedStore(deps, id, at);
        throw err instanceof Error ? err : new Error('storage failed');
      }
    }
    return c.json(
      { created: outcome === 'created', item: present(row) },
      outcome === 'created' ? 201 : 200,
    );
  });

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
    const preview = await savedReading(deps, row.id);
    return c.json({ item: present(row), preview });
  });

  app.delete('/api/admin/knowledge/items/:id', async (c) => {
    currentUser(c);
    const id = idParam(c, 'id');
    const at = deps.clock.now();
    const user = currentUser(c);
    const existing = await knowledge.findKnowledgeById(deps.db, UPLOAD_TENANT_ID, id, null);
    if (!existing) throw new AppError('not_found', 'Knowledge item not found');
    const scope = await knowledgeViewer(deps, user);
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
