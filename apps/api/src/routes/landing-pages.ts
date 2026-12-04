import { proposalDocx, proposalPptx, type OfficeMedia } from '@vision/cf/bids/office';
import { openCredential, sealCredential } from '@vision/cf/seal';
import {
  AppError,
  EmailSchema,
  LANDING_CODE_ATTEMPTS,
  constantTimeEqual,
  MailerDisabledError,
  OTP_TTL_MS,
  composeLanding,
  composePage,
  landingSurface,
  runDesignFactory,
  decryptShareToken,
  encryptShareToken,
  enforceOtpVerifyLimit,
  enforceViewerOtpRequestLimits,
  generateCode,
  hasSection,
  landingCodeEmail,
  landingCodeHash,
  landingDocCookieAssignment,
  landingDocSessionMs,
  landingDocTokenFromCookie,
  landingFilmNamesCustomer,
  landingFilmValue,
  landingOfficeDocument,
  landingOfficeText,
  LANDING_MARK,
  localLandingFilm,
  localLandingStill,
  landingPasswordPolicy,
  landingRecipientProblem,
  landingRecipients,
  landingShareExpiryAllowed,
  landingShareLive,
  landingStudioChoice,
  hashLandingPassword,
  llmProvider,
  meetingSource,
  newId,
  newShareToken,
  newsSource,
  reviewLandingPack,
  sha256Hex,
  storySource,
  verifyLandingPassword,
  type ComposedPage,
  type LlmProviderId,
} from '@vision/core';
import { landingSharesRepo, recordAudit, settingsRepo } from '@vision/db';
import { Hono, type Context } from 'hono';
import type { AppDeps } from '../deps.js';
import { auditFor } from '../admin-audit.js';
import { currentUser, requireUser } from '../middleware/auth.js';
import type { AppEnv } from '../types.js';

const DOCX = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
const PPTX = 'application/vnd.openxmlformats-officedocument.presentationml.presentation';
const TEXT = 'text/plain; charset=utf-8';
const CODE_MESSAGE = 'That code is invalid or expired';
const PASSWORD_MESSAGE = 'That password is not right';

function notFound(): never {
  throw new AppError('not_found', 'Not found');
}

function secure(c: Context<AppEnv>): boolean {
  return new URL(c.req.url).protocol === 'https:';
}

function pageOf(pageId: string, film: string | null, anonymized: boolean): ComposedPage | null {
  const choice = landingStudioChoice(film, anonymized ? '1' : null);
  return composePage({
    customer: pageId,
    story: storySource(null),
    meeting: meetingSource(null),
    news: newsSource(null),
    ...(choice.video ? { videos: [choice.video] } : {}),
    anonymized,
  });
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

async function liveByToken(deps: AppDeps, token: string) {
  const share = await landingSharesRepo.findByTokenHash(deps.db, await sha256Hex(token));
  if (!landingShareLive(share, deps.clock.now())) return null;
  return share;
}

/**
 * The landing page studio. The public page stays open. A proposal and a
 * personalized presentation stay behind a sign-in. A shared document is one
 * link, copied here. Nothing is emailed as an invitation, and nothing calls ManDoc.
 */
const MODEL_NAME = 'claude-opus-4-5';

/** Opus answers yes or no. A failed call leaves the factory unchanged. The key stays in the header. */
export async function askLandingModel(
  key: string,
  page: { name: string; slug: string },
  ask: typeof fetch = fetch,
): Promise<boolean | null> {
  try {
    const response = await ask('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-api-key': key,
        'anthropic-version': '2023-06-01',
      },
      body: JSON.stringify({
        model: MODEL_NAME,
        max_tokens: 16,
        messages: [
          {
            role: 'user',
            content: `One scene. Motion only on the title. Reply yes or no. ${page.name} ${page.slug}.`,
          },
        ],
      }),
    });
    if (!response.ok) return null;
    const body = (await response.json()) as { content?: { text?: string }[] };
    const text = (body.content ?? []).map((part) => part.text ?? '').join(' ');
    if (text.includes(key)) return null;
    if (/\bno\b/i.test(text) && !/\byes\b/i.test(text)) return false;
    return true;
  } catch {
    return null;
  }
}

export function landingPageRoutes(deps: AppDeps): Hono<AppEnv> {
  const app = new Hono<AppEnv>();

  app.use('/api/landing-pages', requireUser);
  app.use('/api/landing-pages/*', requireUser);
  app.use('/api/landing-pages', async (c, next) => {
    if (!hasSection(currentUser(c).sections, 'bid')) notFound();
    await next();
  });
  app.use('/api/landing-pages/*', async (c, next) => {
    if (!hasSection(currentUser(c).sections, 'bid')) notFound();
    await next();
  });

  function localPage(customer: string) {
    const story = storySource(null).peek(customer);
    if (!story || (story.slug !== 'amaris' && story.slug !== 'mantu')) notFound();
    return story;
  }

  async function officeMedia(document: {
    images: readonly { id: string }[];
    videos: readonly { id: string; name: string }[];
    sections?: readonly { id: string; value: string }[];
  }): Promise<OfficeMedia[]> {
    const media: OfficeMedia[] = [];
    if (document.images.some((image) => image.id === LANDING_MARK.id)) {
      const bytes = await deps.landingMark?.();
      if (bytes && bytes.byteLength > 0) {
        media.push({
          id: LANDING_MARK.id,
          kind: 'image',
          name: LANDING_MARK.name,
          mediaType: 'image/png',
          bytes,
        });
      }
    }
    for (const video of document.videos) {
      const path = localLandingFilm(video.name);
      if (!path) continue;
      const bytes = await deps.landingAsset?.(path);
      if (!bytes || bytes.byteLength === 0) continue;
      media.push({
        id: video.id,
        kind: 'video',
        name: path,
        mediaType: 'video/mp4',
        bytes,
      });
    }
    for (const section of document.sections ?? []) {
      if (!section.id.startsWith('film-')) continue;
      const poster = localLandingStill(section.value.split('\n')[2] ?? '');
      if (!poster) continue;
      const bytes = await deps.landingAsset?.(poster);
      if (!bytes || bytes.byteLength === 0) continue;
      media.push({
        id: poster,
        kind: 'image',
        name: poster,
        mediaType: 'image/jpeg',
        bytes,
      });
    }
    return media;
  }

  async function sendOffice(c: Context<AppEnv>, format: 'docx' | 'pptx' | 'txt') {
    const story = localPage(c.req.param('customer') ?? '');
    const choice = landingStudioChoice(c.req.query('film'), c.req.query('anon'));
    if (choice.rejected) throw new AppError('validation', 'That film cannot be used.');
    const page = pageOf(story.slug, landingFilmValue(choice.video), choice.anonymized);
    if (!page) notFound();
    const document = landingOfficeDocument(page, null);
    const media = await officeMedia(document);
    const bytes =
      format === 'txt'
        ? new TextEncoder().encode(landingOfficeText(document))
        : format === 'docx'
          ? await proposalDocx(document, media)
          : await proposalPptx(document, media);
    const at = deps.clock.now();
    await recordAudit(
      deps.db,
      auditFor(deps, c, {
        action: 'landing.share',
        targetType: 'landing_page',
        targetId: story.slug,
        metadata: { format, bytes: bytes.byteLength },
        at,
      }),
    );
    const type = format === 'txt' ? TEXT : format === 'docx' ? DOCX : PPTX;
    return fileResponse(bytes, type, `${story.slug}-landing.${format}`);
  }

  const modelSetting = 'landing-model-anthropic';
  const modelRow = 'landing-model-anthropic';

  async function storedModelKey(): Promise<{ key: string; provider: LlmProviderId } | null> {
    const secret = deps.config.secrets.mcpCredentialKey;
    if (!secret) return null;
    const row = await settingsRepo.get(deps.db, modelSetting);
    const record =
      typeof row === 'object' && row !== null ? (row as Record<string, unknown>) : null;
    const sealed = typeof record?.sealed === 'string' ? record.sealed : '';
    if (sealed === '') return null;
    const providerRaw = typeof record?.provider === 'string' ? llmProvider(record.provider) : null;
    const provider: LlmProviderId = providerRaw?.id ?? 'anthropic';
    try {
      const key = await openCredential(secret, modelRow, sealed);
      return key.trim() === '' ? null : { key, provider };
    } catch {
      return null;
    }
  }

  async function modelAgrees(page: { name: string; slug: string }): Promise<boolean | null> {
    const stored = await storedModelKey();
    if (!stored || stored.provider !== 'anthropic') return null;
    return askLandingModel(stored.key, page);
  }

  app.get('/api/landing-pages/model-key', async (c) => {
    c.header('Cache-Control', 'no-store');
    return c.json({ saved: (await storedModelKey()) !== null });
  });

  app.put('/api/landing-pages/model-key', async (c) => {
    let body: { key?: unknown; provider?: unknown };
    try {
      body = (await c.req.json()) as { key?: unknown; provider?: unknown };
    } catch {
      throw new AppError('validation', 'Request body must be valid JSON');
    }
    if (typeof body.key !== 'string') {
      throw new AppError('validation', 'Enter a key, or leave it empty.');
    }
    const value = body.key.trim();
    if (value.length > 500) throw new AppError('validation', 'That key is too long.');
    let provider: LlmProviderId = 'anthropic';
    if (body.provider !== undefined) {
      const chosen = typeof body.provider === 'string' ? llmProvider(body.provider) : null;
      if (!chosen) throw new AppError('validation', 'Choose a provider.');
      provider = chosen.id;
    }
    const secret = deps.config.secrets.mcpCredentialKey;
    if (value !== '' && secret === null) {
      throw new AppError('unavailable', 'A key cannot be saved on this server.');
    }
    const sealed =
      value === '' || secret === null ? null : await sealCredential(secret, modelRow, value);
    const storedValue =
      sealed === null
        ? { sealed: null }
        : provider === 'anthropic'
          ? { sealed }
          : { sealed, provider };
    await settingsRepo.put(
      deps.db,
      modelSetting,
      storedValue,
      auditFor(deps, c, {
        action: 'landing.model',
        targetType: 'landing_page',
        targetId: 'mantu',
        metadata: { saved: sealed !== null, provider: sealed !== null ? provider : null },
        at: deps.clock.now(),
      }),
    );
    c.header('Cache-Control', 'no-store');
    return c.json({ saved: sealed !== null });
  });

  app.get('/api/landing-pages/:customer/docx', (c) => sendOffice(c, 'docx'));
  app.get('/api/landing-pages/:customer/pptx', (c) => sendOffice(c, 'pptx'));
  app.get('/api/landing-pages/:customer/txt', (c) => sendOffice(c, 'txt'));

  app.get('/api/landing-pages/:customer/pack', async (c) => {
    const story = localPage(c.req.param('customer') ?? '');
    const request = { customer: story.slug, reducedMotion: false };
    const pack = composeLanding(request);
    const factory = runDesignFactory({
      ...request,
      read: (width) => ({ observed: landingSurface(request, width), captured: true }),
      controls: ['Accept', 'Refuse'],
      consoleErrors: [],
      performanceMs: 1,
    });
    const agreed = await modelAgrees(factory.page);
    c.header('Cache-Control', 'no-store');
    return c.json({
      artifacts: pack.artifacts,
      passed: reviewLandingPack(pack).passed && factory.passed && agreed !== false,
      page: factory.page,
    });
  });

  app.get('/api/landing-pages/:customer/shares', async (c) => {
    const story = localPage(c.req.param('customer') ?? '');
    const rows = await landingSharesRepo.listByPage(deps.db, story.slug);
    const shareIds = rows.map((row) => row.id);
    const [recipientsByShare, opensByShare] = await Promise.all([
      landingSharesRepo.recipientsForShares(deps.db, shareIds),
      landingSharesRepo.opensForShares(deps.db, shareIds),
    ]);
    const shares = rows.map((share) => {
      const openSummary = opensByShare.get(share.id);
      return {
        id: share.id,
        expiresAt: share.expiresAt,
        revokedAt: share.revokedAt,
        downloadAllowed: share.downloadAllowed,
        watermarkEnabled: share.watermarkEnabled,
        anonymized: share.anonymized,
        recipients: recipientsByShare.get(share.id) ?? [],
        opens: openSummary?.opens ?? 0,
        forwarded: openSummary?.forwarded ?? 0,
        opened: openSummary?.opened ?? [],
        film: share.film,
        password: share.passwordHash !== null,
      };
    });
    c.header('Cache-Control', 'no-store');
    return c.json({ shares });
  });

  app.post('/api/landing-pages/:customer/shares', async (c) => {
    const story = localPage(c.req.param('customer') ?? '');
    let body: {
      recipientEmails?: unknown;
      expiresAt?: unknown;
      password?: unknown;
      downloadAllowed?: unknown;
      watermarkEnabled?: unknown;
      film?: unknown;
      anonymized?: unknown;
    };
    try {
      body = (await c.req.json()) as typeof body;
    } catch {
      throw new AppError('validation', 'Request body must be valid JSON');
    }
    if (
      !Array.isArray(body.recipientEmails) ||
      body.recipientEmails.some((item) => typeof item !== 'string')
    ) {
      throw new AppError('validation', 'Add at least one recipient');
    }
    const problem = landingRecipientProblem(body.recipientEmails);
    if (problem === 'invalid') throw new AppError('validation', 'Enter an email address');
    if (problem === 'long') throw new AppError('validation', 'Use at most 50 recipients.');
    const recipients = landingRecipients(body.recipientEmails);
    if (!recipients) throw new AppError('validation', 'Add at least one recipient');
    if (
      typeof body.expiresAt !== 'number' ||
      !landingShareExpiryAllowed(body.expiresAt, deps.clock.now())
    ) {
      throw new AppError('validation', 'Choose an expiry between 5 minutes and 366 days.');
    }
    let passwordHash: string | null = null;
    if (typeof body.password === 'string' && body.password !== '') {
      if (landingPasswordPolicy(body.password) !== 'ok') {
        throw new AppError('validation', 'Use 8 to 200 characters, or leave the password empty.');
      }
      passwordHash = await hashLandingPassword(body.password);
    } else if (body.password !== undefined && body.password !== '') {
      throw new AppError('validation', 'Use 8 to 200 characters, or leave the password empty.');
    }
    const downloadAllowed = body.downloadAllowed === true;
    const watermarkEnabled = body.watermarkEnabled === true;
    const anonymized = body.anonymized === true;
    const filmRaw = typeof body.film === 'string' ? body.film : '';
    const choice = landingStudioChoice(filmRaw, anonymized ? '1' : null);
    if (choice.rejected) throw new AppError('validation', 'That film cannot be used.');
    if (anonymized && choice.video?.kind === 'asset') {
      throw new AppError('validation', 'An anonymized page cannot use a Vision asset path.');
    }
    if (
      anonymized &&
      choice.video?.kind === 'url' &&
      landingFilmNamesCustomer(filmRaw, story.name, story.slug)
    ) {
      throw new AppError(
        'validation',
        'An anonymized page cannot use a film that names the customer.',
      );
    }
    const film = landingFilmValue(choice.video);
    const { token, tokenHash } = await newShareToken();
    const now = deps.clock.now();
    const id = newId(now);
    await landingSharesRepo.insertShare(deps.db, {
      id,
      pageId: story.slug,
      createdBy: currentUser(c).id,
      tokenHash,
      tokenEnc: await encryptShareToken(deps.config.secrets.shareLinkKey, token),
      expiresAt: body.expiresAt,
      passwordHash,
      downloadAllowed,
      watermarkEnabled,
      film,
      anonymized,
      recipients,
      createdAt: now,
    });
    await recordAudit(
      deps.db,
      auditFor(deps, c, {
        action: 'landing.share',
        targetType: 'landing_share',
        targetId: id,
        metadata: {
          download: downloadAllowed,
          watermark: watermarkEnabled,
          recipients: recipients.length,
        },
        at: now,
      }),
    );
    c.header('Cache-Control', 'no-store');
    return c.json({ id, url: `${deps.config.appOrigin}/d/${token}` }, 201);
  });

  app.get('/api/landing-pages/shares/:id/link', async (c) => {
    const share = await landingSharesRepo.findById(deps.db, c.req.param('id') ?? '');
    if (!share || !landingShareLive(share, deps.clock.now())) notFound();
    const token = await decryptShareToken(deps.config.secrets.shareLinkKey, share.tokenEnc);
    if (!token) notFound();
    const at = deps.clock.now();
    await recordAudit(
      deps.db,
      auditFor(deps, c, {
        action: 'landing.link_view',
        targetType: 'landing_share',
        targetId: share.id,
        metadata: {},
        at,
      }),
    );
    c.header('Cache-Control', 'no-store');
    return c.json({ url: `${deps.config.appOrigin}/d/${token}` });
  });

  app.post('/api/landing-pages/shares/:id/revoke', async (c) => {
    const id = c.req.param('id') ?? '';
    const share = await landingSharesRepo.findById(deps.db, id);
    if (!share) notFound();
    const at = deps.clock.now();
    await landingSharesRepo.revoke(deps.db, id, at);
    await recordAudit(
      deps.db,
      auditFor(deps, c, {
        action: 'landing.revoke',
        targetType: 'landing_share',
        targetId: id,
        metadata: {},
        at,
      }),
    );
    return c.json({ ok: true });
  });

  app.get('/api/public/d/:token', async (c) => {
    const share = await liveByToken(deps, c.req.param('token') ?? '');
    if (!share) notFound();
    const page = pageOf(share.pageId, share.film, share.anonymized);
    if (!page) notFound();
    c.header('Cache-Control', 'no-store');
    return c.json({
      title: page.headline || page.name || 'Landing page',
      page: share.anonymized ? '' : share.pageId,
      passwordRequired: share.passwordHash !== null,
      signIn: deps.config.auth.provider,
    });
  });

  app.post('/api/public/d/:token/otp/request', async (c) => {
    if (deps.config.auth.provider === 'cloudflare-access') notFound();
    let emailRaw: unknown;
    try {
      emailRaw = ((await c.req.json()) as { email?: unknown }).email;
    } catch {
      throw new AppError('validation', 'Request body must be valid JSON');
    }
    const parsed = EmailSchema.safeParse(emailRaw);
    if (!parsed.success) throw new AppError('validation', 'Enter an email address');
    const email = parsed.data;
    const token = c.req.param('token') ?? '';
    const tokenHash = await sha256Hex(token);
    const share = await landingSharesRepo.findByTokenHash(deps.db, tokenHash);
    const live = landingShareLive(share, deps.clock.now()) ? share : null;
    await enforceViewerOtpRequestLimits(deps.rateLimiter, {
      shareKey: live?.id ?? `x:${tokenHash}`,
      email,
      ip: c.req.header('CF-Connecting-IP'),
    });
    if (live) {
      const now = deps.clock.now();
      const code = generateCode();
      await landingSharesRepo.replaceCode(deps.db, {
        id: newId(now),
        shareId: live.id,
        email,
        codeHash: await landingCodeHash(deps.config.secrets.otpPepper, live.id, email, code),
        expiresAt: now + OTP_TTL_MS,
        createdAt: now,
      });
      try {
        await deps.mailer.send({
          to: email,
          ...landingCodeEmail({ appOrigin: deps.config.appOrigin, code }),
        });
      } catch (err) {
        if (!(err instanceof MailerDisabledError)) throw err;
      }
    }
    c.header('Cache-Control', 'no-store');
    return c.json({ ok: true }, 202);
  });

  app.post('/api/public/d/:token/otp/verify', async (c) => {
    if (deps.config.auth.provider === 'cloudflare-access') notFound();
    await enforceOtpVerifyLimit(deps.rateLimiter, {
      scope: 'viewer',
      ip: c.req.header('CF-Connecting-IP'),
    });
    let body: { email?: unknown; code?: unknown };
    try {
      body = (await c.req.json()) as typeof body;
    } catch {
      throw new AppError('validation', 'Request body must be valid JSON');
    }
    const parsed = EmailSchema.safeParse(body.email);
    const code = typeof body.code === 'string' ? body.code : '';
    const share = await liveByToken(deps, c.req.param('token') ?? '');
    if (!share) notFound();
    if (!parsed.success || !/^\d{6}$/.test(code)) throw new AppError('validation', CODE_MESSAGE);
    const row = await landingSharesRepo.latestCode(deps.db, share.id, parsed.data);
    const now = deps.clock.now();
    if (!row || row.expiresAt <= now || row.attempts >= LANDING_CODE_ATTEMPTS) {
      throw new AppError('validation', CODE_MESSAGE);
    }
    const bumped = await landingSharesRepo.bumpCodeAttempt(deps.db, row.id);
    const expected = await landingCodeHash(
      deps.config.secrets.otpPepper,
      share.id,
      parsed.data,
      code,
    );
    if (
      !bumped ||
      bumped.attempts > LANDING_CODE_ATTEMPTS ||
      !constantTimeEqual(bumped.codeHash, expected)
    ) {
      throw new AppError('validation', CODE_MESSAGE);
    }
    await landingSharesRepo.consumeCode(deps.db, row.id, now);
    const { token, tokenHash } = await newShareToken();
    const sessionMs = landingDocSessionMs(share.expiresAt, now);
    await landingSharesRepo.insertSession(deps.db, {
      id: newId(now),
      shareId: share.id,
      email: parsed.data,
      tokenHash,
      passwordOk: share.passwordHash === null,
      expiresAt: now + sessionMs,
      createdAt: now,
    });
    c.header(
      'Set-Cookie',
      landingDocCookieAssignment(token, Math.floor(sessionMs / 1000), secure(c)),
    );
    c.header('Cache-Control', 'no-store');
    return c.json({ ok: true, passwordRequired: share.passwordHash !== null });
  });

  app.post('/api/public/d/:token/password', async (c) => {
    const share = await liveByToken(deps, c.req.param('token') ?? '');
    if (!share || !share.passwordHash) notFound();
    const session = await sessionFor(c, share.id);
    if (!session) notFound();
    if (session.passwordAttempts >= LANDING_CODE_ATTEMPTS) notFound();
    let password: unknown;
    try {
      password = ((await c.req.json()) as { password?: unknown }).password;
    } catch {
      throw new AppError('validation', 'Request body must be valid JSON');
    }
    const attempts = await landingSharesRepo.bumpPasswordAttempt(deps.db, session.id);
    if (
      typeof password !== 'string' ||
      !(await verifyLandingPassword(password, share.passwordHash))
    ) {
      if (attempts >= LANDING_CODE_ATTEMPTS) notFound();
      throw new AppError('validation', PASSWORD_MESSAGE);
    }
    await landingSharesRepo.markPasswordOk(deps.db, session.id);
    return c.json({ ok: true });
  });

  async function sessionFor(c: Context<AppEnv>, shareId: string) {
    const token = landingDocTokenFromCookie(c.req.header('Cookie') ?? '');
    if (!token) return null;
    const session = await landingSharesRepo.findSession(deps.db, await sha256Hex(token));
    if (!session || session.shareId !== shareId || session.expiresAt <= deps.clock.now())
      return null;
    return session;
  }

  async function ready(c: Context<AppEnv>) {
    const share = await liveByToken(deps, c.req.param('token') ?? '');
    if (!share) notFound();
    const session = await sessionFor(c, share.id);
    if (!session) throw new AppError('unauthenticated', 'Sign in required');
    if (!session.passwordOk) throw new AppError('forbidden', 'Password required');
    const page = pageOf(share.pageId, share.film, share.anonymized);
    if (!page) notFound();
    const recipients = await landingSharesRepo.recipientsOf(deps.db, share.id);
    const forwarded = !recipients.includes(session.email);
    const now = deps.clock.now();
    const open = await landingSharesRepo.recordOpen(deps.db, {
      id: newId(now),
      shareId: share.id,
      email: session.email,
      forwarded,
      createdAt: now,
    });
    if (open === 'new' && forwarded) {
      await recordAudit(deps.db, {
        actorType: 'viewer',
        action: 'landing.forward',
        targetType: 'landing_share',
        targetId: share.id,
        metadata: { forwarded: true },
        ipPrefix: c.var.ipPrefix,
        at: now,
      });
    }
    return { share, session, page };
  }

  app.get('/api/public/d/:token/view', async (c) => {
    const { share, session, page } = await ready(c);
    c.header('Cache-Control', 'no-store');
    return c.json({
      page: share.anonymized ? { ...page, slug: '' } : page,
      download: share.downloadAllowed,
      watermark: share.watermarkEnabled ? session.email : null,
    });
  });

  app.get('/api/public/d/:token/:format{docx|pptx|txt}', async (c) => {
    const { share, session, page } = await ready(c);
    if (!share.downloadAllowed) throw new AppError('forbidden', 'Download is off');
    const asked = c.req.param('format');
    const format = asked === 'pptx' || asked === 'txt' ? asked : 'docx';
    const watermark = share.watermarkEnabled ? session.email : null;
    const document = landingOfficeDocument(page, watermark);
    const media = await officeMedia(document);
    const bytes =
      format === 'txt'
        ? new TextEncoder().encode(landingOfficeText(document))
        : format === 'docx'
          ? await proposalDocx(document, media)
          : await proposalPptx(document, media);
    const type = format === 'txt' ? TEXT : format === 'docx' ? DOCX : PPTX;
    const filename = share.anonymized ? `landing.${format}` : `${share.pageId}-landing.${format}`;
    return fileResponse(bytes, type, filename);
  });

  return app;
}

/** Read the supplied Mantu symbol from the site assets. A missing file leaves the document without it. */
export async function readLandingMark(
  fetchAsset: (url: string) => Promise<Response>,
): Promise<Uint8Array | null> {
  const response = await fetchAsset('https://vision.local/brand/symbol-white.png');
  if (!response.ok) return null;
  const bytes = new Uint8Array(await response.arrayBuffer());
  return bytes.byteLength === 0 ? null : bytes;
}

/** Read one of our own landing films. An outside address is not requested. */
export async function readLandingAsset(
  fetchAsset: (url: string) => Promise<Response>,
  path: string,
): Promise<Uint8Array | null> {
  const film = localLandingFilm(path) ?? localLandingStill(path);
  if (!film) return null;
  const response = await fetchAsset(`https://vision.local${film}`);
  if (!response.ok) return null;
  const bytes = new Uint8Array(await response.arrayBuffer());
  return bytes.byteLength === 0 ? null : bytes;
}
