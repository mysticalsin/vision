import {
  AppError,
  VIEWER_CODE_REQUESTED,
  VIEWER_SESSION_MAX_MS,
  ViewerRequestOtpBody,
  ViewerVerifyOtpBody,
  contentDisposition,
  documentCanPreview,
  documentDisposition,
  emailDomain,
  enforceOtpVerifyLimit,
  enforceViewerOtpRequestLimits,
  issueOtp,
  newId,
  newViewerSessionToken,
  normalizeEmail,
  parseByteRange,
  parseViewerCookie,
  serializeViewerCookie,
  sessionIdHash,
  sha256Hex,
  shareState,
  verifyOtp,
  viewerSendAllowed,
  viewerSessionExpiry,
  withNewViewerToken,
  documentCodeEmail,
  type OtpDeps,
} from '@vision/core';
import { createDocumentOtpStore, documents, recordAudit } from '@vision/db';
import { Hono, type Context } from 'hono';
import { getCookie, setCookie } from 'hono/cookie';
import { accessEmail } from '../access.js';
import { afterResponse } from '../after-response.js';
import type { AppDeps } from '../deps.js';
import type { AppEnv } from '../types.js';
import { parseJson } from '../validate.js';

export const DOC_VIEWER_COOKIE = '__Host-vision_doc';

const invalidCode = () => new AppError('validation', 'Invalid or expired code');

type PublicDocument = NonNullable<Awaited<ReturnType<typeof documents.findByTokenHash>>>;

/**
 * Document links: `/api/public/files/:token`. Email-gated links use the same code check as a
 * screening (Vision OTP, or Cloudflare Access on `/auth/s/d/:token`). A public link serves the
 * file from the token alone. The file is read only after that check.
 */
export function publicDocumentRoutes(deps: AppDeps): Hono<AppEnv> {
  const app = new Hono<AppEnv>();
  const { db, clock, config, storage } = deps;
  const base = '/api/public/files/:token';
  const otpStore = createDocumentOtpStore(db);

  app.use('/api/public/files/*', async (c, next) => {
    await next();
    if (!c.res.headers.has('Cache-Control')) c.res.headers.set('Cache-Control', 'no-store');
  });

  const otpDeps = (): OtpDeps => ({
    otpStore,
    clock,
    pepper: config.secrets.otpPepper,
  });

  async function lookup(c: Context<AppEnv>) {
    const tokenHash = await sha256Hex(c.req.param('token') ?? '');
    return { tokenHash, share: await documents.findByTokenHash(db, tokenHash) };
  }

  const active = (share: PublicDocument | null): share is PublicDocument =>
    share !== null && shareState(share, clock.now()) === 'active';

  async function sessionFor(c: Context<AppEnv>, share: PublicDocument | null) {
    if (!share) return null;
    const tokens = parseViewerCookie(getCookie(c, DOC_VIEWER_COOKIE));
    const hashes = await Promise.all(
      tokens.map((token) => sessionIdHash(config.secrets.sessionPepper, token)),
    );
    return documents.findSession(db, hashes, share.shareId, clock.now());
  }

  /**
   * Public and active: the token is enough. Email: a session for this share.
   * An ended public link is 410. An ended or unknown email link is 401 until a session
   * proves the caller already opened it, and then 410. The two failures use the same words.
   */
  async function open(c: Context<AppEnv>) {
    const { share } = await lookup(c);
    const session = await sessionFor(c, share);
    if (share?.accessMode === 'public') {
      if (!active(share)) throw new AppError('gone', 'This document link has ended');
      return { share, session: null };
    }
    if (!active(share)) {
      if (session) throw new AppError('gone', 'This document link has ended');
      throw new AppError('unauthenticated', 'Verify your email to continue');
    }
    if (!session) throw new AppError('unauthenticated', 'Verify your email to continue');
    return { share, session };
  }

  function describe(share: PublicDocument, viewerEmail: string | null) {
    return {
      state: 'open' as const,
      access: share.accessMode,
      title: share.title,
      filename: share.filename,
      contentType: share.contentType,
      size: share.sizeBytes,
      message: share.message,
      expiresAt: share.expiresAt,
      sender: { name: share.senderName ?? 'A colleague', email: share.senderEmail },
      viewerEmail,
      preview: documentCanPreview(share.contentType, share.sizeBytes),
    };
  }

  async function establishSession(c: Context<AppEnv>, share: PublicDocument, email: string) {
    const now = clock.now();
    const normalized = normalizeEmail(email);
    const viewer = await documents.ensureViewer(db, {
      id: newId(now),
      shareId: share.shareId,
      email: normalized,
      domain: emailDomain(normalized),
      at: now,
    });
    const { token, idHash } = await newViewerSessionToken(config.secrets.sessionPepper);
    await documents.createSession(db, {
      idHash,
      viewerId: viewer.id,
      shareId: share.shareId,
      expiresAt: viewerSessionExpiry(share.expiresAt, now),
      createdAt: now,
    });
    await recordAudit(db, {
      actorType: 'viewer',
      actorId: viewer.id,
      action: 'document.verify',
      targetType: 'document_share',
      targetId: share.shareId,
      ipPrefix: c.var.ipPrefix,
      at: now,
    });
    const presented = parseViewerCookie(getCookie(c, DOC_VIEWER_COOKIE));
    setCookie(c, DOC_VIEWER_COOKIE, serializeViewerCookie(withNewViewerToken(presented, token)), {
      httpOnly: true,
      secure: true,
      sameSite: 'Lax',
      path: '/',
      maxAge: VIEWER_SESSION_MAX_MS / 1000,
    });
  }

  app.get(base, async (c) => {
    const opened = await open(c);
    return c.json(describe(opened.share, opened.session?.email ?? null));
  });

  app.get(`${base}/file`, async (c) => {
    const { share } = await open(c);
    const inline = c.req.query('disposition') === 'inline';
    const kind = documentDisposition(share.contentType, inline);
    const rangeHeader = c.req.header('Range');
    const parsed = parseByteRange(rangeHeader, share.sizeBytes);
    if (parsed.kind === 'unsatisfiable') {
      return new Response(null, {
        status: 416,
        headers: {
          'Content-Range': `bytes */${share.sizeBytes}`,
          'Accept-Ranges': 'bytes',
          'Cache-Control': 'private, no-store',
        },
      });
    }
    const object = await storage.get(
      share.r2Key,
      parsed.kind === 'partial' ? { range: parsed.range } : undefined,
    );
    if (!object) throw new AppError('not_found', 'File not found');
    const length = parsed.kind === 'partial' ? parsed.length : object.size;
    const headers: Record<string, string> = {
      'Content-Type': share.contentType,
      'Content-Length': String(length),
      'Content-Disposition': contentDisposition(share.filename, kind),
      'Accept-Ranges': 'bytes',
      'Cache-Control': 'private, no-store',
      'X-Content-Type-Options': 'nosniff',
    };
    if (parsed.kind === 'partial') {
      const end = parsed.offset + parsed.length - 1;
      headers['Content-Range'] = `bytes ${parsed.offset}-${end}/${share.sizeBytes}`;
    }
    return new Response(object.body, { status: parsed.kind === 'partial' ? 206 : 200, headers });
  });

  if (config.auth.provider === 'cloudflare-access') {
    app.post(`${base}/otp/:step{request|verify}`, () => {
      throw new AppError('not_found', 'Not found');
    });
    const { audViewer } = config.auth;
    app.get('/auth/s/d/:token', async (c) => {
      c.header('Cache-Control', 'no-store');
      const token = c.req.param('token') ?? '';
      const page = `/files/${encodeURIComponent(token)}`;
      const failed = () => c.redirect(`${page}?error=verify`, 302);
      try {
        await enforceOtpVerifyLimit(deps.rateLimiter, {
          scope: 'viewer',
          ip: c.req.header('CF-Connecting-IP'),
        });
      } catch (err) {
        if (err instanceof AppError) return failed();
        throw err;
      }
      const tokenHash = await sha256Hex(token);
      const share = await documents.findByTokenHash(db, tokenHash);
      if (!active(share)) return c.redirect(page, 302);
      const email = await accessEmail(c, deps, audViewer);
      if (email === null) return failed();
      await establishSession(c, share, email);
      return c.redirect(page, 302);
    });
  }

  app.post(`${base}/otp/request`, async (c) => {
    const { email } = await parseJson(c, ViewerRequestOtpBody);
    const { tokenHash, share } = await lookup(c);
    const shareKey = share?.shareId ?? `x:${tokenHash}`;
    await enforceViewerOtpRequestLimits(deps.rateLimiter, {
      shareKey,
      email,
      ip: c.req.header('CF-Connecting-IP'),
    });
    const allowed = active(share);
    const withinCeiling = await viewerSendAllowed(
      deps.rateLimiter,
      allowed && share ? share.shareId : `refused:${shareKey}`,
    );
    if (allowed && share && withinCeiling) {
      await afterResponse(c, 'document code delivery', async () => {
        const { code } = await issueOtp(otpDeps(), {
          purpose: 'viewer',
          email,
          shareId: share.shareId,
        });
        await deps.mailer.send({
          to: email,
          ...documentCodeEmail({ appOrigin: config.appOrigin, code, title: share.title }),
        });
      });
    }
    return c.json({ ok: true, message: VIEWER_CODE_REQUESTED }, 202);
  });

  app.post(`${base}/otp/verify`, async (c) => {
    const { email, code } = await parseJson(c, ViewerVerifyOtpBody);
    await enforceOtpVerifyLimit(deps.rateLimiter, {
      scope: 'viewer',
      ip: c.req.header('CF-Connecting-IP'),
    });
    const { share } = await lookup(c);
    if (!active(share)) throw invalidCode();
    if (
      (await verifyOtp(otpDeps(), {
        purpose: 'viewer',
        email,
        code,
        shareId: share.shareId,
      })) !== 'ok'
    ) {
      throw invalidCode();
    }
    await establishSession(c, share, email);
    return c.json({ ok: true });
  });

  return app;
}
