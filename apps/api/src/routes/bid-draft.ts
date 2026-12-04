import { readUpload } from '@vision/cf/knowledge/upload';
import {
  AppError,
  bidAssetPrefix,
  canActForSection,
  checkClaim,
  CONTEXT_MAX,
  factWindow,
  fillProposal,
  ftsMatchQuery,
  hasSection,
  knowledgeOriginalKey,
  knowledgeTextKey,
  labeledLine,
  needTokens,
  newId,
  RFP_TEXT_MAX,
  sliceSpan,
  templateField,
  BID_TITLE_MAX,
  UPLOAD_TENANT_ID,
  type Citation,
  type FactCompany,
  type FilledField,
} from '@vision/core';
import {
  access,
  bidsRepo,
  facts,
  knowledge,
  recordAudit,
  type BidAssetRow,
  type BidFieldRow,
  type BidRow,
} from '@vision/db';
import type { Hono } from 'hono';
import { auditFor } from '../admin-audit.js';
import type { AppDeps } from '../deps.js';
import { currentUser } from '../middleware/auth.js';
import type { AppEnv, StaffUser } from '../types.js';
import { idParam } from '../validate.js';
import { pastWorkFor } from './bid-past.js';

function textField(form: FormData, key: string): string | undefined {
  const value = form.get(key);
  return typeof value === 'string' ? value : undefined;
}

function presentField(row: BidFieldRow) {
  return {
    id: row.fieldId,
    label: templateField(row.fieldId)?.label ?? row.fieldId,
    status: row.status,
    value: row.value,
    reason: row.reason,
    ownerSection: row.ownerSection,
    rule: row.rule,
    citation: row.citation,
  };
}

export interface BidView {
  row: BidRow;
  fields: BidFieldRow[];
  assets: BidAssetRow[];
  review: { reviewedAt: number; reviewedBy: string } | null;
}

export function presentBid(view: BidView) {
  return {
    bid: {
      id: view.row.id,
      title: view.row.title,
      company: view.row.company,
      templateId: view.row.templateId,
      templateVersion: view.row.templateVersion,
      updatedAt: view.row.updatedAt,
    },
    fields: view.fields.map(presentField),
    coverage: bidsRepo.meter(view.fields),
    sources: { rfp: view.row.rfpText, context: view.row.context },
    assets: view.assets.map((asset) => ({
      id: asset.id,
      kind: asset.kind,
      name: asset.name,
      mediaType: asset.mediaType,
    })),
    review: view.review ? { at: view.review.reviewedAt } : null,
  };
}

/** The bid, plus past work from Spotlight Rev or the local sample. */
export async function presentBidResponse(deps: AppDeps, view: BidView) {
  return { ...presentBid(view), pastWork: await pastWorkFor(deps, view.row.company) };
}

export async function loadBidView(deps: AppDeps, id: string): Promise<BidView> {
  const row = await bidsRepo.findBid(deps.db, id);
  if (!row) throw new AppError('not_found', 'Not found');
  const [fields, assets, review] = await Promise.all([
    bidsRepo.fieldsFor(deps.db, id),
    bidsRepo.assetsFor(deps.db, id),
    bidsRepo.findReview(deps.db, id),
  ]);
  return { row, fields, assets, review };
}

function openField(fields: readonly BidFieldRow[]): boolean {
  return fields.some((field) => field.status !== 'filled');
}

async function knowledgeScope(deps: AppDeps, user: StaffUser) {
  return {
    userId: user.id,
    admin: await access.isActualAdmin(deps.db, user.id, deps.config.secrets.bootstrapAdminEmail),
  };
}

async function storeRfp(
  deps: AppDeps,
  file: File,
  form: FormData,
  user: StaffUser,
  title: string,
  at: number,
  c: Parameters<typeof auditFor>[1],
): Promise<{ itemId: string; text: string }> {
  const draft = await readUpload(
    file,
    {
      title,
      kind: 'rfp',
      label: 'sales_knowledge',
      confidentiality: 'internal',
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
  if (draft.item.text.length > RFP_TEXT_MAX)
    throw new AppError('validation', 'That file is too large');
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
        kind: 'rfp',
        label: 'sales_knowledge',
        bytes: draft.bytes.byteLength,
        mediaType: draft.mediaType,
        sha256: draft.item.provenance.contentSha256,
      },
      at,
    }),
  );
  if (outcome !== 'created') {
    const existing = await knowledge.findVisibleKnowledgeBySha(
      deps.db,
      UPLOAD_TENANT_ID,
      draft.item.provenance.contentSha256,
      await knowledgeScope(deps, user),
    );
    if (!existing) throw new AppError('validation', 'That file could not be read');
    return { itemId: existing.id, text: draft.item.text };
  }
  await deps.storage.put(knowledgeOriginalKey(id), draft.bytes, { contentType: draft.mediaType });
  await deps.storage.put(knowledgeTextKey(id), draft.item.text, {
    contentType: 'text/plain; charset=utf-8',
  });
  return { itemId: id, text: draft.item.text };
}

/** Draft bids. The caller already holds `bid`. */
export function mountBidDraftRoutes(app: Hono<AppEnv>, deps: AppDeps): void {
  app.get('/api/bids', async (c) => {
    const rows = await bidsRepo.listBids(deps.db);
    const fieldsByBid = await bidsRepo.fieldsForBids(
      deps.db,
      rows.map((row) => row.id),
    );
    const bids = rows.map((row) => ({
      id: row.id,
      title: row.title,
      company: row.company,
      updatedAt: row.updatedAt,
      coverage: bidsRepo.meter(fieldsByBid.get(row.id) ?? []),
    }));
    return c.json({ bids });
  });

  app.post('/api/bids', async (c) => {
    const user = currentUser(c);
    let form: FormData;
    try {
      form = await c.req.formData();
    } catch {
      throw new AppError('validation', 'A file or context is required');
    }
    const title = (textField(form, 'title') ?? '').trim();
    const company = textField(form, 'company');
    const context = (textField(form, 'context') ?? '').trim();
    if (title === '' || title.length > BID_TITLE_MAX)
      throw new AppError('validation', 'A title is required');
    if (company !== 'mantu' && company !== 'amaris') {
      throw new AppError('validation', 'That company is not available');
    }
    const companyName: FactCompany = company;
    if (context.length > CONTEXT_MAX) throw new AppError('validation', 'That context is too long');
    const file = form.get('file');
    const hasFile = file instanceof File && file.size > 0;
    if (!hasFile && context === '')
      throw new AppError('validation', 'A file or context is required');
    const at = deps.clock.now();
    const rfp = hasFile ? await storeRfp(deps, file, form, user, title, at, c) : null;
    const rfpText = rfp?.text ?? '';
    const factRows = await facts.listFacts(deps.db, { admin: true, sections: user.sections });
    const companyFacts = factRows.filter(
      (row) => row.company === companyName && row.kind === 'fact',
    );
    let passages: { itemId: string; chunkId: string; text: string }[] = [];
    if (hasSection(user.sections, 'knowledge')) {
      const need = labeledLine(rfpText, 'Need');
      const tokens = needTokens(need?.value ?? '');
      if (tokens.length > 0) {
        const hits = await knowledge.searchKnowledge(
          deps.db,
          UPLOAD_TENANT_ID,
          { match: ftsMatchQuery(tokens.join(' ')) },
          await knowledgeScope(deps, user),
        );
        passages = hits.map((hit) => ({
          itemId: hit.item.id,
          chunkId: hit.chunkId,
          text: hit.text,
        }));
      }
    }
    const filled: FilledField[] = fillProposal({
      company: companyName,
      now: at,
      facts: companyFacts,
      rfpText,
      context,
      passages,
      knowledgeAllowed: hasSection(user.sections, 'knowledge'),
    });
    const id = newId(at + 2);
    await bidsRepo.insertBid(
      deps.db,
      {
        id,
        title,
        company: companyName,
        rfpItemId: rfp?.itemId ?? null,
        rfpText,
        context,
        fields: filled,
        actorId: user.id,
        at,
      },
      auditFor(deps, c, {
        action: 'bid.create',
        targetType: 'bid',
        targetId: id,
        metadata: { company: companyName, fields: filled.length },
        at,
      }),
    );
    const loaded = await loadBidView(deps, id);
    return c.json(await presentBidResponse(deps, loaded), 201);
  });

  app.get('/api/bids/:id{[0-9A-HJKMNP-TV-Z]{26}}', async (c) => {
    const loaded = await loadBidView(deps, idParam(c, 'id'));
    return c.json(await presentBidResponse(deps, loaded));
  });

  app.delete('/api/bids/:id{[0-9A-HJKMNP-TV-Z]{26}}', async (c) => {
    const user = currentUser(c);
    const existing = await bidsRepo.findBid(deps.db, idParam(c, 'id'));
    if (!existing) throw new AppError('not_found', 'Not found');
    const fields = await bidsRepo.fieldsFor(deps.db, existing.id);
    const allowed = fields.every((field) => canActForSection(user.sections, field.ownerSection));
    if (!allowed) throw new AppError('forbidden', 'Forbidden');
    const at = deps.clock.now();
    await deps.storage.deletePrefix(bidAssetPrefix(existing.id));
    const removed = await bidsRepo.deleteBid(
      deps.db,
      existing,
      auditFor(deps, c, {
        action: 'bid.deleted',
        targetType: 'bid',
        targetId: existing.id,
        metadata: { tenantId: existing.tenantId },
        at,
      }),
    );
    if (!removed) throw new AppError('not_found', 'Not found');
    return c.body(null, 204);
  });

  app.post('/api/bids/:id{[0-9A-HJKMNP-TV-Z]{26}}/fields/:fieldId/validate', async (c) => {
    const user = currentUser(c);
    const loaded = await loadBidView(deps, idParam(c, 'id'));
    const fieldId = c.req.param('fieldId') ?? '';
    const template = templateField(fieldId);
    const current = loaded.fields.find((field) => field.fieldId === fieldId);
    if (!template || !current) throw new AppError('not_found', 'Not found');
    if (!canActForSection(user.sections, current.ownerSection)) {
      throw new AppError('forbidden', 'Forbidden');
    }
    let body: unknown;
    try {
      body = await c.req.json();
    } catch {
      throw new AppError('validation', 'Request body must be valid JSON');
    }
    const record = body as { value?: unknown; citation?: unknown };
    if (typeof record.value !== 'string') throw new AppError('validation', 'A value is required');
    const citation = await resolveCitation(deps, user, loaded.row, record.citation);
    const claim = checkClaim({ value: record.value, citation, rule: current.rule });
    if (!claim.ok) throw new AppError('validation', claim.reason);
    const at = deps.clock.now();
    await bidsRepo.validateField(
      deps.db,
      loaded.row.id,
      fieldId,
      { value: record.value.trim(), citation },
      user.id,
      at,
      auditFor(deps, c, {
        action: 'bid.validate',
        targetType: 'bid_field',
        targetId: `${loaded.row.id}:${fieldId}`,
        metadata: { fieldId, citation: citation.type },
        at,
      }),
    );
    const again = await loadBidView(deps, loaded.row.id);
    return c.json(await presentBidResponse(deps, again));
  });

  app.post('/api/bids/:id{[0-9A-HJKMNP-TV-Z]{26}}/export', async (c) => {
    const loaded = await loadBidView(deps, idParam(c, 'id'));
    if (openField(loaded.fields)) throw new AppError('conflict', 'A field is still open');
    const at = deps.clock.now();
    await recordAudit(
      deps.db,
      auditFor(deps, c, {
        action: 'bid.export',
        targetType: 'bid',
        targetId: loaded.row.id,
        metadata: { fields: loaded.fields.length },
        at,
      }),
    );
    return c.json({
      ...(await presentBidResponse(deps, loaded)),
      exportedAt: at,
    });
  });

  app.post('/api/bids/:id{[0-9A-HJKMNP-TV-Z]{26}}/share', async (c) => {
    const user = currentUser(c);
    const loaded = await loadBidView(deps, idParam(c, 'id'));
    if (openField(loaded.fields)) throw new AppError('conflict', 'A field is still open');
    const at = deps.clock.now();
    await bidsRepo.insertShare(
      deps.db,
      loaded.row.id,
      user.id,
      at,
      auditFor(deps, c, {
        action: 'bid.share',
        targetType: 'bid',
        targetId: loaded.row.id,
        metadata: { href: `/bids/${loaded.row.id}` },
        at,
      }),
    );
    return c.json({ href: `/bids/${loaded.row.id}` });
  });
}

async function resolveCitation(
  deps: AppDeps,
  user: StaffUser,
  bid: BidRow,
  raw: unknown,
): Promise<Citation> {
  if (typeof raw !== 'object' || raw === null)
    throw new AppError('validation', 'A citation is required');
  const body = raw as {
    type?: unknown;
    factId?: unknown;
    itemId?: unknown;
    chunkId?: unknown;
    start?: unknown;
    end?: unknown;
  };
  if (body.type === 'fact') {
    if (typeof body.factId !== 'string') throw new AppError('validation', 'A citation is required');
    const fact = await facts.findFact(deps.db, body.factId);
    if (!fact) throw new AppError('validation', 'A citation is required');
    if (!canActForSection(user.sections, fact.ownerSection)) {
      throw new AppError('forbidden', 'Forbidden');
    }
    const window = factWindow(fact.source, fact.value);
    if (!window) throw new AppError('validation', 'The value is not in the cited span');
    return {
      type: 'fact',
      factId: fact.id,
      start: window.start,
      end: window.end,
      span: window.span,
    };
  }
  const start = body.start;
  const end = body.end;
  if (typeof start !== 'number' || typeof end !== 'number') {
    throw new AppError('validation', 'A citation is required');
  }
  if (body.type === 'context') {
    const span = sliceSpan(bid.context, start, end);
    if (!span) throw new AppError('validation', 'The citation is too long');
    return { type: 'context', start, end, span };
  }
  if (body.type === 'rfp') {
    const span = sliceSpan(bid.rfpText, start, end);
    if (!span) throw new AppError('validation', 'The citation is too long');
    return { type: 'rfp', start, end, span };
  }
  if (body.type === 'knowledge') {
    if (typeof body.itemId !== 'string' || typeof body.chunkId !== 'string') {
      throw new AppError('validation', 'A citation is required');
    }
    if (!hasSection(user.sections, 'knowledge')) throw new AppError('forbidden', 'Forbidden');
    const visible = await knowledge.findKnowledgeById(
      deps.db,
      UPLOAD_TENANT_ID,
      body.itemId,
      await knowledgeScope(deps, user),
    );
    if (!visible) throw new AppError('validation', 'A citation is required');
    const text = await knowledge.knowledgeChunkText(deps.db, body.itemId, body.chunkId);
    if (text === null) throw new AppError('validation', 'A citation is required');
    const span = sliceSpan(text, start, end);
    if (!span) throw new AppError('validation', 'The citation is too long');
    return { type: 'knowledge', itemId: body.itemId, chunkId: body.chunkId, start, end, span };
  }
  throw new AppError('validation', 'A citation is required');
}
