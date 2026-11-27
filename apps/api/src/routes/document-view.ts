import {
  AppError,
  DOCUMENT_MAX_BYTES,
  documentDownloadDecision,
  documentViewDecision,
  parseViewerCookie,
  previewOffice,
  sessionIdHash,
  shareState,
  stampOffice,
  verifyDocumentGrant,
} from '@vision/core';
import { documents, shares as shareRepo, viewers } from '@vision/db';
import { Hono, type Context } from 'hono';
import { getCookie } from 'hono/cookie';
import { stampPdf } from '../documents/stamp.js';
import type { AppDeps } from '../deps.js';
import type { AppEnv } from '../types.js';
import { VIEWER_COOKIE } from './public-share.js';

async function readBytes(
  body: ReadableStream<Uint8Array>,
  max: number,
): Promise<Uint8Array | null> {
  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (!value) continue;
    size += value.byteLength;
    if (size > max) {
      await reader.cancel();
      return null;
    }
    chunks.push(value);
  }
  const out = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}

function disposition(kind: 'inline' | 'attachment', filename: string): string {
  const ascii = filename.replace(/[^\x20-\x7e]/g, '_').replaceAll('"', '');
  return `${kind}; filename="${ascii || 'document'}"`;
}

/** Bytes for a document grant. The grant is checked again, with the viewer cookie and the live share. */
export function documentViewRoutes(deps: AppDeps): Hono<AppEnv> {
  const app = new Hono<AppEnv>();
  const { db, storage, clock, config } = deps;

  app.get('/api/public/documents/:grant', (c) => serve(c, 'view'));
  app.get('/api/public/documents/:grant/file', (c) => serve(c, 'download'));

  async function serve(c: Context<AppEnv>, mode: 'view' | 'download'): Promise<Response> {
    const token = c.req.param('grant') ?? '';
    c.header('Cache-Control', 'private, no-store');
    const claims = await verifyDocumentGrant(token, config.secrets.playbackSecret, clock.now());
    if (!claims) throw new AppError('unauthenticated', 'Invalid grant');
    const share = await shareRepo.findById(db, claims.shareId);
    if (!share || shareState(share, clock.now()) !== 'active') {
      throw new AppError('not_found', 'Not found');
    }
    const link = await documents.linkForShare(db, share.id);
    if (
      !link?.servable ||
      link.documentId !== claims.documentId ||
      link.versionId !== claims.versionId ||
      link.watermark !== claims.watermark ||
      link.downloadAllowed !== claims.download
    ) {
      throw new AppError('not_found', 'Not found');
    }
    const hashes = await Promise.all(
      parseViewerCookie(getCookie(c, VIEWER_COOKIE)).map((value) =>
        sessionIdHash(config.secrets.sessionPepper, value),
      ),
    );
    const session = await viewers.findSession(db, hashes, share.id, clock.now());
    if (
      !session ||
      session.viewerId !== claims.sub.slice('viewer:'.length) ||
      session.email !== claims.email ||
      (link.passwordHash !== null && !session.passwordOk)
    ) {
      throw new AppError('unauthenticated', 'Invalid grant');
    }

    const decision =
      mode === 'download'
        ? documentDownloadDecision({
            downloadAllowed: link.downloadAllowed,
            watermarkEnabled: link.watermark,
            fileType: link.fileType,
            byteSize: link.byteSize,
          })
        : documentViewDecision({
            watermarkEnabled: link.watermark,
            fileType: link.fileType,
            byteSize: link.byteSize,
          });
    if (decision === 'deny' || decision === 'unstampable') {
      throw new AppError('forbidden', 'This file cannot be opened');
    }

    if (mode === 'view') {
      await documents.recordOpen(db, {
        shareId: share.id,
        viewerId: session.viewerId,
        at: clock.now(),
        audit: {
          actorType: 'viewer',
          actorId: session.viewerId,
          action: 'document.open',
          targetType: 'share',
          targetId: share.id,
          metadata: { documentId: link.documentId },
          at: clock.now(),
        },
      });
    }

    const stored = await storage.get(link.r2Key);
    if (!stored) throw new AppError('not_found', 'Not found');

    if (decision === 'allow') {
      return new Response(stored.body, {
        headers: {
          'Content-Type': link.contentType,
          'Content-Length': String(stored.size),
          'Content-Disposition': disposition(
            mode === 'download' ? 'attachment' : 'inline',
            link.filename,
          ),
          'Cache-Control': 'private, no-store',
          'X-Content-Type-Options': 'nosniff',
        },
      });
    }

    const bytes = await readBytes(stored.body, DOCUMENT_MAX_BYTES);
    if (!bytes) throw new AppError('forbidden', 'This file cannot be opened');

    if (decision === 'preview') {
      const preview = previewOffice(bytes, link.fileType);
      if (!preview) throw new AppError('forbidden', 'This file cannot be opened');
      return Response.json(preview, {
        headers: { 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff' },
      });
    }

    const stamped =
      link.fileType === 'pdf'
        ? await stampPdf(bytes, session.email)
        : stampOffice(bytes, link.fileType, session.email);
    if (!stamped) throw new AppError('forbidden', 'This file cannot be opened');

    if (mode === 'view' && link.fileType !== 'pdf') {
      const preview = previewOffice(stamped, link.fileType);
      if (!preview) throw new AppError('forbidden', 'This file cannot be opened');
      return Response.json(preview, {
        headers: { 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff' },
      });
    }

    const type =
      link.fileType === 'pdf'
        ? 'application/pdf'
        : link.fileType === 'docx'
          ? 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
          : link.fileType === 'pptx'
            ? 'application/vnd.openxmlformats-officedocument.presentationml.presentation'
            : 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
    return new Response(stamped, {
      headers: {
        'Content-Type': type,
        'Content-Length': String(stamped.byteLength),
        'Content-Disposition': disposition(
          mode === 'download' ? 'attachment' : 'inline',
          link.filename,
        ),
        'Cache-Control': 'private, no-store',
        'X-Content-Type-Options': 'nosniff',
      },
    });
  }

  return app;
}
