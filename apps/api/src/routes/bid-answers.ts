import { proposalDocx, proposalPptx, type OfficeMedia } from '@vision/cf/bids/office';
import {
  AppError,
  answerPendingMessage,
  answerBlock,
  assembleProposal,
  pastWorkText,
  proposalText,
  bidAssetKey,
  bidAssetName,
  bidAssetTooLarge,
  BID_ASSET_LIMIT,
  classifyBidAsset,
  newId,
  readObjectBytes,
  templateField,
  type BidAssetType,
} from '@vision/core';
import { bidsRepo, recordAudit, type BidAssetRow } from '@vision/db';
import type { Context, Hono } from 'hono';
import { auditFor } from '../admin-audit.js';
import type { AppDeps } from '../deps.js';
import { currentUser } from '../middleware/auth.js';
import type { AppEnv } from '../types.js';
import { idParam } from '../validate.js';
import { pastWorkFor } from './bid-past.js';
import { loadBidView, presentBidResponse, type BidView } from './bid-draft.js';

const ID = '[0-9A-HJKMNP-TV-Z]{26}';
const DOCX = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
const PPTX = 'application/vnd.openxmlformats-officedocument.presentationml.presentation';

function blockOf(view: BidView) {
  return answerBlock({
    openFields: view.fields.filter((field) => field.status !== 'filled').length,
    images: view.assets.filter((asset) => asset.kind === 'image').length,
    videos: view.assets.filter((asset) => asset.kind === 'video').length,
    reviewed: view.review !== null,
  });
}

function officeType(asset: BidAssetRow): BidAssetType | null {
  if (
    asset.mediaType === 'image/png' ||
    asset.mediaType === 'image/jpeg' ||
    asset.mediaType === 'video/mp4'
  ) {
    return asset.mediaType;
  }
  return null;
}

async function officeParts(deps: AppDeps, view: BidView): Promise<OfficeMedia[]> {
  const parts: OfficeMedia[] = [];
  for (const asset of view.assets) {
    const bytes = await readObjectBytes(deps.storage, bidAssetKey(view.row.id, asset.id));
    const mediaType = officeType(asset);
    if (!bytes || !mediaType) throw new AppError('unavailable', 'Could not write the answer');
    parts.push({ id: asset.id, kind: asset.kind, name: asset.name, mediaType, bytes });
  }
  return parts;
}

function fileResponse(bytes: Uint8Array, type: string, filename: string): Response {
  return new Response(new Uint8Array(bytes), {
    status: 200,
    headers: {
      'Content-Type': type,
      'Content-Disposition': `attachment; filename="${filename}"`,
      'Cache-Control': 'private, no-store',
    },
  });
}

/** Pictures, videos, the review, and the Word, PowerPoint, and plain-text files. The caller already holds `bid`. */
export function mountBidAnswerRoutes(app: Hono<AppEnv>, deps: AppDeps): void {
  app.post(`/api/bids/:id{${ID}}/assets`, async (c) => {
    const user = currentUser(c);
    const view = await loadBidView(deps, idParam(c, 'id'));
    let form: FormData;
    try {
      form = await c.req.formData();
    } catch {
      throw new AppError('validation', 'Choose a PNG, a JPEG, or an MP4.');
    }
    const file = form.get('file');
    if (!(file instanceof File) || file.size === 0) {
      throw new AppError('validation', 'Choose a PNG, a JPEG, or an MP4.');
    }
    const bytes = new Uint8Array(await file.arrayBuffer());
    const classified = classifyBidAsset(bytes);
    if (!classified) throw new AppError('validation', 'Choose a PNG, a JPEG, or an MP4.');
    if (bidAssetTooLarge(classified.kind, bytes.byteLength)) {
      throw new AppError('validation', 'That file is too large');
    }
    const held = view.assets.filter((asset) => asset.kind === classified.kind).length;
    if (held >= BID_ASSET_LIMIT) {
      throw new AppError(
        'validation',
        classified.kind === 'image' ? 'Four pictures is the limit.' : 'Four videos is the limit.',
      );
    }
    const at = deps.clock.now();
    const assetId = newId(at);
    const name = bidAssetName(file.name, classified.mediaType);
    const key = bidAssetKey(view.row.id, assetId);
    await deps.storage.put(key, bytes, { contentType: classified.mediaType });
    try {
      await bidsRepo.insertAsset(
        deps.db,
        {
          id: assetId,
          bidId: view.row.id,
          kind: classified.kind,
          name,
          mediaType: classified.mediaType,
          byteSize: bytes.byteLength,
          actorId: user.id,
          at,
        },
        auditFor(deps, c, {
          action: 'bid.asset',
          targetType: 'bid_asset',
          targetId: assetId,
          metadata: { op: 'add', kind: classified.kind, bytes: bytes.byteLength },
          at,
        }),
      );
    } catch (err) {
      await deps.storage.delete(key);
      throw err;
    }
    return c.json(await presentBidResponse(deps, await loadBidView(deps, view.row.id)), 201);
  });

  app.get(`/api/bids/:id{${ID}}/assets/:assetId{${ID}}`, async (c) => {
    const view = await loadBidView(deps, idParam(c, 'id'));
    const assetId = c.req.param('assetId') ?? '';
    const asset = view.assets.find((item) => item.id === assetId);
    if (!asset) throw new AppError('not_found', 'Not found');
    const bytes = await readObjectBytes(deps.storage, bidAssetKey(view.row.id, asset.id));
    if (!bytes) throw new AppError('not_found', 'Not found');
    const filename = asset.name.replace(/"/g, '');
    return new Response(new Uint8Array(bytes), {
      status: 200,
      headers: {
        'Content-Type': asset.mediaType,
        'Content-Disposition': `inline; filename="${filename}"`,
        'Cache-Control': 'private, no-store',
      },
    });
  });

  app.delete(`/api/bids/:id{${ID}}/assets/:assetId{${ID}}`, async (c) => {
    const view = await loadBidView(deps, idParam(c, 'id'));
    const assetId = c.req.param('assetId') ?? '';
    const asset = view.assets.find((item) => item.id === assetId);
    if (!asset) throw new AppError('not_found', 'Not found');
    const at = deps.clock.now();
    const removed = await bidsRepo.deleteAsset(
      deps.db,
      view.row.id,
      asset.id,
      at,
      auditFor(deps, c, {
        action: 'bid.asset',
        targetType: 'bid_asset',
        targetId: asset.id,
        metadata: { op: 'remove', kind: asset.kind },
        at,
      }),
    );
    if (!removed) throw new AppError('not_found', 'Not found');
    await deps.storage.delete(bidAssetKey(view.row.id, asset.id));
    return c.json(await presentBidResponse(deps, await loadBidView(deps, view.row.id)));
  });

  app.post(`/api/bids/:id{${ID}}/review`, async (c) => {
    const user = currentUser(c);
    const view = await loadBidView(deps, idParam(c, 'id'));
    const block = blockOf(view);
    if (block === 'open' || block === 'media') {
      throw new AppError('conflict', answerPendingMessage(block) ?? 'A field is still open');
    }
    if (block === 'ready' && view.review) {
      return c.json({ href: `/bids/${view.row.id}`, reviewedAt: view.review.reviewedAt });
    }
    const at = deps.clock.now();
    await bidsRepo.markReviewed(
      deps.db,
      view.row.id,
      user.id,
      at,
      auditFor(deps, c, {
        action: 'bid.review',
        targetType: 'bid',
        targetId: view.row.id,
        metadata: { fields: view.fields.length, assets: view.assets.length },
        at,
      }),
      auditFor(deps, c, {
        action: 'bid.share',
        targetType: 'bid',
        targetId: view.row.id,
        metadata: { href: `/bids/${view.row.id}` },
        at,
      }),
    );
    return c.json({ href: `/bids/${view.row.id}`, reviewedAt: at });
  });

  async function sendOffice(c: Context<AppEnv>, format: 'docx' | 'pptx' | 'txt') {
    const view = await loadBidView(deps, idParam(c, 'id'));
    const message = answerPendingMessage(blockOf(view));
    if (message) throw new AppError('conflict', message);
    const past = await pastWorkFor(deps, view.row.company);
    const document = assembleProposal({
      title: view.row.title,
      company: view.row.company,
      fields: view.fields.map((field) => ({
        id: field.fieldId,
        label: templateField(field.fieldId)?.label ?? field.fieldId,
        status: field.status,
        value: field.value,
      })),
      media: view.assets.map((asset) => ({ id: asset.id, kind: asset.kind, name: asset.name })),
      pastWork: pastWorkText(past),
    });
    const bytes =
      format === 'txt'
        ? new TextEncoder().encode(proposalText(document))
        : format === 'docx'
          ? await proposalDocx(document, await officeParts(deps, view))
          : await proposalPptx(document, await officeParts(deps, view));
    const at = deps.clock.now();
    await recordAudit(
      deps.db,
      auditFor(deps, c, {
        action: 'bid.export',
        targetType: 'bid',
        targetId: view.row.id,
        metadata: { format, bytes: bytes.byteLength },
        at,
      }),
    );
    const type = format === 'txt' ? 'text/plain; charset=utf-8' : format === 'docx' ? DOCX : PPTX;
    const filename =
      format === 'txt' ? 'proposal.txt' : format === 'docx' ? 'proposal.docx' : 'proposal.pptx';
    return fileResponse(bytes, type, filename);
  }

  app.get(`/api/bids/:id{${ID}}/answers/docx`, (c) => sendOffice(c, 'docx'));
  app.get(`/api/bids/:id{${ID}}/answers/pptx`, (c) => sendOffice(c, 'pptx'));
  app.get(`/api/bids/:id{${ID}}/answers/txt`, (c) => sendOffice(c, 'txt'));
}
