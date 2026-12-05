import {
  ACCESS_LIMITED,
  VIEWER_CODE_REQUESTED,
  analyticsAllowed,
  AppError,
  CONSENT_POLICY_VERSION,
  currentConsent,
  domainLockAllows,
  emailDomain,
  enforceConsentLimit,
  enforcePlaybackGrantLimit,
  enforceQuestionLimit,
  ViewerConsentBody,
  ViewerQuestionBody,
  ASSUMPTION_ID_MAX,
  ASSUMPTION_UNIT_MAX,
  buyerFacingShareTitle,
  buyerShareStillOpen,
  enforceOtpVerifyLimit,
  enforceViewerEventLimit,
  enforceViewerOtpRequestLimits,
  ipBucket,
  issueOtp,
  newViewerSessionToken,
  normalizeEvent,
  parseViewerCookie,
  PlaybackGrantBody,
  resolveRightsGate,
  ROOM_SETTING_KEYS,
  serializeViewerCookie,
  sessionIdHash,
  sha256Hex,
  shareState,
  nativeGrantTtlSeconds,
  resolveRetentionMonths,
  signGrant,
  statDeltaOf,
  verifyOtp,
  VIEWER_SESSION_MAX_MS,
  viewerSendAllowed,
  ViewerEventInput,
  ViewerRequestOtpBody,
  ViewerVerifyOtpBody,
  viewerCodeEmail,
  forwardNoticeEmail,
  viewerSessionExpiry,
  withNewViewerToken,
  type OtpDeps,
} from '@vision/core';
import { problemRoom, recordAudit, rooms, settingsRepo, viewers } from '@vision/db';
import { Hono, type Context } from 'hono';
import { z } from 'zod';
import { getCookie, setCookie } from 'hono/cookie';
import { accessEmail } from '../access.js';
import { afterResponse } from '../after-response.js';
import type { AppDeps } from '../deps.js';
import type { AppEnv } from '../types.js';
import { idParam, parseJson, parseOptionalJson } from '../validate.js';

export const VIEWER_COOKIE = '__Host-vision_viewer';

/**
 * Share id used when the token matches nothing. The withdrawal lookup still runs, so an unknown token does the
 * same database work as a revoked or expired one.
 */
const UNKNOWN_SHARE_ID = '00000000000000000000000000';

/** The one error every failed verification returns: wrong, reused, expired, locked, never issued, or a dead link. */
const invalidCode = () => new AppError('validation', 'Invalid or expired code');

type PublicShare = NonNullable<Awaited<ReturnType<typeof viewers.findShareByTokenHash>>>;

/**
 * Screenings, viewer side: `/api/public/s/:token/*`. The share token in the path is the only credential for the
 * landing state and code requests. An email-gated share also needs a viewer session for THAT share (cookie
 * `__Host-vision_viewer`, after an email code). A share marked `public` serves the reel, poster, and playback
 * grant from the token alone: no email, no code, no Cloudflare Access PIN. Every request hashes the token and
 * looks the share up, whatever the token looks like. Before a session, an email-gated link answers the same as
 * one that is unknown, revoked or expired. A public link is the exception, and only when the token matches it.
 */
export function publicShareRoutes(deps: AppDeps): Hono<AppEnv> {
  const app = new Hono<AppEnv>();
  const { db, clock, config, storage } = deps;
  const base = '/api/public/s/:token';

  // Responses depend on a cookie and on time, so none of them are stored (Referrer-Policy is set globally).
  app.use('/api/public/*', async (c, next) => {
    await next();
    if (!c.res.headers.has('Cache-Control')) c.res.headers.set('Cache-Control', 'no-store');
  });

  const otpDeps = (): OtpDeps => ({
    otpStore: deps.otpStore,
    clock,
    pepper: config.secrets.otpPepper,
  });

  /** SHA-256 of the path token (always computed, even for garbage) and the one lookup. */
  async function lookup(c: Context<AppEnv>) {
    const tokenHash = await sha256Hex(c.req.param('token') ?? '');
    return { tokenHash, share: await viewers.findShareByTokenHash(db, tokenHash) };
  }

  const isActive = (share: PublicShare | null): share is PublicShare =>
    share !== null && shareState(share, clock.now()) === 'active';

  /**
   * The live share and the viewer session that belongs to it. Without a session, a live link, a dead link and an
   * unknown token answer the same 401. A session on a link that is no longer active is 410.
   */
  async function viewerHashes(c: Context<AppEnv>) {
    const tokens = parseViewerCookie(getCookie(c, VIEWER_COOKIE));
    return Promise.all(tokens.map((t) => sessionIdHash(config.secrets.sessionPepper, t)));
  }

  async function viewerContext(c: Context<AppEnv>) {
    const { share } = await lookup(c);
    const hashes = await viewerHashes(c);
    const shareId = share?.id ?? UNKNOWN_SHARE_ID;
    if (!isActive(share)) {
      const session = await viewers.findSessionForWithdrawal(db, hashes, shareId);
      if (!session) throw new AppError('unauthenticated', 'Verify your email to continue');
      throw new AppError('gone', 'This screening has ended');
    }
    const session = await viewers.findSession(db, hashes, share.id, clock.now());
    if (!session) throw new AppError('unauthenticated', 'Verify your email to continue');
    if (!(await mayOpen(share, session.email))) throw accessLimited();
    return { share, session };
  }

  /**
   * Watch paths. A fully public share (no organisation lock) opens from the token. Anything else uses the
   * email session, including a public row that also has a domain lock: that combination is refused at create
   * time, and if it is ever stored it falls back to the email gate.
   */
  async function openForWatch(c: Context<AppEnv>) {
    const found = await lookup(c);
    const unlocked =
      found.share !== null &&
      (found.share.domainLock === null || found.share.domainLock.length === 0);
    if (found.share?.accessMode === 'public' && unlocked) {
      if (!isActive(found.share)) throw new AppError('gone', 'This screening has ended');
      return { share: found.share, session: null };
    }
    return viewerContext(c);
  }

  /** The domain lock (if any) checked server-side: an exact domain, or an address the creator invited by name. */
  async function mayOpen(share: PublicShare, email: string): Promise<boolean> {
    if (share.domainLock === null || share.domainLock.length === 0) return true;
    return domainLockAllows(share.domainLock, email, await rooms.isInvited(db, share.id, email));
  }

  /** One neutral answer for any address the lock keeps out; it names no allowed domain. */
  const accessLimited = () =>
    new AppError(
      'forbidden',
      'This screening is limited to invited people. Ask the sender for access.',
      { reason: ACCESS_LIMITED },
    );

  // ------------------------------------------------------------ landing

  /** Facts every screening page shows, whatever the link: no token, no session, nothing about any screening. */
  app.get('/api/public/meta', async (c) => {
    const stored = await settingsRepo.get(deps.db, 'retentionMonths');
    return c.json({
      privacyContactEmail: config.privacyContactEmail,
      authProvider: config.auth.provider,
      retentionMonths: resolveRetentionMonths(stored),
    });
  });

  /** A denial or a withdrawal is the latest choice. A later Allow is a new choice. */
  async function refuseIfDenied(viewerId: string): Promise<void> {
    if (currentConsent(await rooms.latestConsent(db, viewerId)) === false) {
      throw new AppError('forbidden', 'You said no, so this was not saved.');
    }
  }

  /**
   * What the server log keeps for a room failure. A query failure is the code `query`.
   * Any other error is its class name. No message, stack, table, or constraint name.
   * The client still sees only the internal code.
   */
  function roomFailureLog(err: unknown): string {
    if (!(err instanceof Error)) return 'unknown';
    if (err.message.startsWith('Failed query:')) return 'query';
    return err.name;
  }

  /** A room failure stays generic. Buyer content never reaches the client. */
  async function roomResult<T>(work: () => Promise<T>): Promise<T> {
    try {
      return await work();
    } catch (err) {
      if (err instanceof AppError) throw err;
      console.error(`room failed: ${roomFailureLog(err)}`);
      throw new Error('room failed', { cause: err });
    }
  }

  /** The same stored gate `rightsVerdict` uses when a link is created. */
  async function shareGate() {
    return resolveRightsGate(await settingsRepo.get(db, ROOM_SETTING_KEYS.rightsGate));
  }

  /**
   * The same `rightsVerdict` as link creation. A missing or unreviewed record is hidden
   * when the gate is enforce, and stays visible when it is off.
   */
  function stillOpen(
    row: Parameters<typeof rooms.factsOf>[0] | null | undefined,
    gate: Awaited<ReturnType<typeof shareGate>>,
  ): boolean {
    return buyerShareStillOpen(row ? rooms.factsOf(row) : null, gate, clock.now());
  }

  app.get(`${base}/room`, async (c) => {
    c.header('Cache-Control', 'private, no-store');
    return roomResult(async () => {
      const opened = await openForWatch(c);
      // A public link has no viewer to attach a room to. Watching still works; the calculator does not.
      if (!opened.session) return c.json({ available: false });
      const { share, session } = opened;
      if (session.email === 'erased' || session.email.startsWith('erased:')) {
        throw new AppError('forbidden', 'This screening is unavailable');
      }
      const gate = resolveRightsGate(await settingsRepo.get(db, ROOM_SETTING_KEYS.rightsGate));
      const room = await problemRoom.roomFor(db, {
        shareId: share.id,
        viewerId: session.viewerId,
        at: clock.now(),
        gate,
      });
      return c.json(room);
    });
  });

  /** An explicit open. A room read does not record one. */
  app.post(`${base}/room/open`, async (c) => {
    c.header('Cache-Control', 'private, no-store');
    return roomResult(async () => {
      const { share, session } = await viewerContext(c);
      if (session.email === 'erased' || session.email.startsWith('erased:')) {
        throw new AppError('forbidden', 'This screening is unavailable');
      }
      await refuseIfDenied(session.viewerId);
      const gate = resolveRightsGate(await settingsRepo.get(db, ROOM_SETTING_KEYS.rightsGate));
      const room = await problemRoom.roomFor(db, {
        shareId: share.id,
        viewerId: session.viewerId,
        at: clock.now(),
        gate,
      });
      if (
        room.available &&
        analyticsAllowed(await rooms.latestConsent(db, session.viewerId)) &&
        !(await problemRoom.hasOpen(db, share.id, session.viewerId))
      ) {
        await problemRoom.markOpen(db, {
          shareId: share.id,
          viewerId: session.viewerId,
          at: clock.now(),
        });
      }
      return c.body(null, 204);
    });
  });

  app.post(`${base}/room/assumptions`, async (c) => {
    c.header('Cache-Control', 'private, no-store');
    return roomResult(async () => {
      const { share, session } = await viewerContext(c);
      if (session.email === 'erased' || session.email.startsWith('erased:')) {
        throw new AppError('forbidden', 'This screening is unavailable');
      }
      await refuseIfDenied(session.viewerId);
      const body = await parseJson(
        c,
        z.object({
          assumptionId: z.string().trim().min(1).max(ASSUMPTION_ID_MAX),
          value: z.number(),
          unit: z.string().trim().min(1).max(ASSUMPTION_UNIT_MAX),
        }),
      );
      await problemRoom.saveRoomAssumption(db, {
        shareId: share.id,
        viewerId: session.viewerId,
        assumptionId: body.assumptionId,
        value: body.value,
        unit: body.unit,
        at: clock.now(),
      });
      return c.json({ stored: true });
    });
  });

  app.post(`${base}/room/brief`, async (c) => {
    c.header('Cache-Control', 'private, no-store');
    return roomResult(async () => {
      const { share, session } = await viewerContext(c);
      if (session.email === 'erased' || session.email.startsWith('erased:')) {
        throw new AppError('forbidden', 'This screening is unavailable');
      }
      await refuseIfDenied(session.viewerId);
      const body = await parseJson(c, z.object({ body: z.string().trim().min(1).max(4000) }));
      const existing = (await problemRoom.briefsFor(db, share.id)).find(
        (row) => row.viewerId === session.viewerId,
      );
      if (existing?.status === 'released') {
        throw new AppError('conflict', 'This brief has been released');
      }
      await problemRoom.saveBrief(db, {
        shareId: share.id,
        viewerId: session.viewerId,
        body: body.body,
        at: clock.now(),
      });
      return c.json({ stored: true });
    });
  });

  app.get(base, async (c) => {
    // The token is still hashed and looked up. The answer does not say whether it matched, and it does not name
    // the sender. Those facts wait until a viewer session (the reel).
    await lookup(c);
    return c.json({ state: 'verify' });
  });

  // ------------------------------------------------------------ verification

  /**
   * Everything that follows a verified email, by whichever route verified it: records the viewer (forward notice
   * included), starts the session, audits it and sets the cookie.
   */
  async function establishViewerSession(c: Context<AppEnv>, share: PublicShare, email: string) {
    const now = clock.now();
    const viewer = await viewers.ensureViewer(db, {
      shareId: share.id,
      email,
      domain: emailDomain(email),
      creatorId: share.createdBy,
      at: now,
    });
    if (
      viewer.created &&
      viewer.origin === 'forward' &&
      (await viewerSendAllowed(deps.rateLimiter, share.id))
    ) {
      await afterResponse(c, 'forward notice delivery', () =>
        deps.mailer.send({
          to: share.senderEmail,
          ...forwardNoticeEmail({
            appOrigin: config.appOrigin,
            viewerEmail: email,
            title: share.title,
          }),
        }),
      );
    }

    const { token, idHash } = await newViewerSessionToken(config.secrets.sessionPepper);
    const expiresAt = viewerSessionExpiry(share.expiresAt, now);
    await viewers.createSession(db, {
      idHash,
      viewerId: viewer.id,
      shareId: share.id,
      expiresAt,
      createdAt: now,
    });
    await recordAudit(db, {
      actorType: 'viewer',
      actorId: viewer.id,
      action: 'viewer.verify',
      targetType: 'share',
      targetId: share.id,
      ipPrefix: c.var.ipPrefix,
      at: now,
    });

    // Keep only live sessions of OTHER screenings: expired or revoked tokens and an older session of this very
    // screening (replaced by the new one) must not occupy the five slots.
    const presented = parseViewerCookie(getCookie(c, VIEWER_COOKIE));
    const presentedHashes = await Promise.all(
      presented.map((t) => sessionIdHash(config.secrets.sessionPepper, t)),
    );
    const live = await viewers.liveSessions(db, presentedHashes, now);
    const kept = presented.filter((_, i) =>
      live.some((s) => s.idHash === presentedHashes[i] && s.shareId !== share.id),
    );
    const tokens = withNewViewerToken(kept, token);
    setCookie(c, VIEWER_COOKIE, serializeViewerCookie(tokens), {
      httpOnly: true,
      secure: true,
      sameSite: 'Lax',
      path: '/',
      // The 7-day ceiling, not this session's own end: the cookie holds sessions of several screenings and a short
      // one must not wipe the others. The server enforces each session's expiry.
      maxAge: VIEWER_SESSION_MAX_MS / 1000,
    });
  }

  // With Cloudflare Access the code is Cloudflare's: no Vision code is issued, so do not answer as if one was sent.
  if (config.auth.provider === 'cloudflare-access') {
    app.post(`${base}/otp/:step{request|verify}`, () => {
      throw new AppError('not_found', 'Not found');
    });
  }

  app.post(`${base}/otp/request`, async (c) => {
    const { email } = await parseJson(c, ViewerRequestOtpBody);
    const { tokenHash, share } = await lookup(c);
    const shareKey = share?.id ?? `x:${tokenHash}`;
    // Counted for every link, live or not (a dead link's stand-in key is its token hash), before anything is sent.
    await enforceViewerOtpRequestLimits(deps.rateLimiter, {
      shareKey,
      email,
      ip: c.req.header('CF-Connecting-IP'),
    });
    // One answer whoever asks: an address outside the lock, or any address on an ended or unknown link, is not told
    // so. Every path does the same counted work (one lock check, one send-ceiling hit), so there is no early return
    // to time; only the delivery, which runs after the response, is skipped. Refused hits count on their own key, so
    // they cannot use up the ceiling that invited people's codes depend on.
    const opens =
      share !== null
        ? await mayOpen(share, email)
        : await rooms.isInvited(db, shareKey, email).then(() => false);
    const allowed = isActive(share) && opens;
    const withinCeiling = await viewerSendAllowed(
      deps.rateLimiter,
      allowed ? shareKey : `refused:${shareKey}`,
    );
    // Beyond the per-screening ceiling nothing is sent, silently.
    if (isActive(share) && allowed && withinCeiling) {
      await afterResponse(c, 'viewer code delivery', async () => {
        const { code } = await issueOtp(otpDeps(), {
          purpose: 'viewer',
          email,
          shareId: share.id,
        });
        await deps.mailer.send({
          to: email,
          ...viewerCodeEmail({ appOrigin: config.appOrigin, code, title: share.title }),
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
    if (!isActive(share)) throw invalidCode();
    // 'invalid' | 'expired' | 'locked' are one external error: they would reveal whether a code was issued.
    if (
      (await verifyOtp(otpDeps(), { purpose: 'viewer', email, code, shareId: share.id })) !== 'ok'
    ) {
      throw invalidCode();
    }
    if (!(await mayOpen(share, email))) throw accessLimited();

    await establishViewerSession(c, share, email);
    return c.json({ ok: true });
  });

  // Cloudflare Access One-time PIN: Access emailed and checked the code; here the signed assertion is checked and
  // the same viewer rules as `otp/verify` apply. Browser navigation, so every outcome is a redirect to the page.
  if (config.auth.provider === 'cloudflare-access') {
    const { audViewer } = config.auth;
    app.get('/auth/s/:token', async (c) => {
      c.header('Cache-Control', 'no-store');
      const page = `/s/${encodeURIComponent(c.req.param('token'))}`;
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
      const { share } = await lookup(c);
      // An ended link shows its ended page; nothing is created for it.
      if (!isActive(share)) return c.redirect(page, 302);
      const email = await accessEmail(c, deps, audViewer);
      if (email === null) return failed();
      if (!(await mayOpen(share, email))) return c.redirect(`${page}?error=access`, 302);
      await establishViewerSession(c, share, email);
      return c.redirect(page, 302);
    });
  }

  // ------------------------------------------------------------ the screening room

  app.get(`${base}/reel`, async (c) => {
    const { share, session } = await openForWatch(c);
    const token = c.req.param('token');
    const items = await viewers.reelOf(db, share.id);
    const [rights, receipt, gate] = await Promise.all([
      rooms.rightsFor(
        db,
        items.map((i) => i.videoId),
      ),
      session ? rooms.latestConsent(db, session.viewerId) : Promise.resolve(null),
      shareGate(),
    ]);
    return c.json({
      title: buyerFacingShareTitle(
        share.title,
        items.map((item) => ({
          title: item.title,
          audience: rights.get(item.videoId)?.audience ?? null,
        })),
      ),
      message: share.message,
      expiresAt: share.expiresAt,
      sender: { name: share.senderName, email: share.senderEmail },
      viewerEmail: session?.email ?? null,
      access: share.accessMode,
      watermark: share.watermark,
      consent: {
        required: true,
        // No person on a public link: there is no Allow receipt, so nothing is recorded.
        analytics: session ? currentConsent(receipt) : null,
        policyVersion: CONSENT_POLICY_VERSION,
      },
      items: items.flatMap((i) => {
        // Rights that no longer allow a link omit the story. The page must not say it was here.
        if (!stillOpen(rights.get(i.videoId), gate)) return [];
        // Re-checked on every read: the create-time check was not atomic and videos are archived or deleted later.
        const available = i.status === 'published' && i.durationMs !== null;
        return [
          {
            videoId: i.videoId,
            title: i.title,
            durationMs: available ? i.durationMs : null,
            posterUrl: available ? `/api/public/s/${token}/videos/${i.videoId}/poster` : null,
            chapters: available ? (i.chapters ?? []) : [],
            illustrative: rights.get(i.videoId)?.status === 'illustrative',
            available,
          },
        ];
      }),
    });
  });

  /**
   * The share's video with a published version a buyer may still see, or a plain 404. A story whose
   * rights no longer allow a link uses that same 404: not a 403, and not a different body from a video
   * the link does not contain.
   */
  async function playableItem(shareId: string, videoId: string) {
    const item = await viewers.itemOf(db, shareId, videoId);
    const [rights, gate] = await Promise.all([
      item ? rooms.rightsOf(db, videoId) : Promise.resolve(null),
      shareGate(),
    ]);
    if (
      !item ||
      item.status !== 'published' ||
      item.versionId === null ||
      item.durationMs === null ||
      !stillOpen(rights, gate)
    ) {
      throw new AppError('not_found', 'Video not available');
    }
    return { ...item, versionId: item.versionId, durationMs: item.durationMs };
  }

  app.get(`${base}/videos/:videoId/poster`, async (c) => {
    const { share } = await openForWatch(c);
    const item = await playableItem(share.id, idParam(c, 'videoId'));
    const poster = item.posterKey ? await storage.get(item.posterKey) : null;
    if (!poster) throw new AppError('not_found', 'Poster not found');
    return new Response(poster.body, {
      headers: {
        'Content-Type': 'image/jpeg',
        'Content-Length': String(poster.size),
        // Never cache a buyer poster: if the audience becomes internal or rights revoke, nothing stays stored.
        'Cache-Control': 'private, no-store',
      },
    });
  });

  app.post(`${base}/videos/:videoId/playback-grant`, async (c) => {
    const { share, session } = await openForWatch(c);
    await enforcePlaybackGrantLimit(
      deps.rateLimiter,
      session
        ? `viewer:${session.viewerId}`
        : `public:${share.id}:${ipBucket(c.req.header('CF-Connecting-IP'))}`,
    );
    const item = await playableItem(share.id, idParam(c, 'videoId'));
    if (!item.hlsPrefix) throw new AppError('not_found', 'Video not available');
    const body = await parseOptionalJson(c, PlaybackGrantBody);

    const ttlSeconds = body.native
      ? nativeGrantTtlSeconds(item.durationMs)
      : config.playbackGrantTtlSeconds;
    // An email session never outlives itself. A public grant never outlives the screening.
    const exp = session
      ? Math.min(clock.now() + ttlSeconds * 1000, session.expiresAt)
      : share.expiresAt === null
        ? clock.now() + ttlSeconds * 1000
        : Math.min(clock.now() + ttlSeconds * 1000, share.expiresAt);
    const grant = await signGrant(
      {
        sub: session ? `viewer:${session.viewerId}` : `public:${share.id}`,
        shareId: share.id,
        videoId: item.videoId,
        versionId: item.versionId,
        exp,
      },
      config.secrets.playbackSecret,
    );
    // `now` lets the player schedule its refresh from the server's clock, not the device's.
    return c.json({ grant, exp, now: clock.now(), base: `/api/play/${grant}/` });
  });

  // ------------------------------------------------------------ tracking

  app.post(`${base}/events`, async (c) => {
    const { share, session } = await viewerContext(c);
    await enforceViewerEventLimit(deps.rateLimiter, session.idHash);
    const body = await parseJson(c, ViewerEventInput);
    // The id must be one of the share's available videos before anything is stored for it.
    const item = await playableItem(share.id, body.videoId);
    const event = normalizeEvent(body, item.durationMs);
    // Optional analytics: nothing is stored without an accepted receipt for the current policy; the answer is the same.
    if (!analyticsAllowed(await rooms.latestConsent(db, session.viewerId))) {
      return c.body(null, 204);
    }
    await viewers.recordEvent(db, {
      shareId: share.id,
      viewerId: session.viewerId,
      videoId: item.videoId,
      type: event.type,
      positionMs: event.positionMs,
      watchedMs: event.watchedMs,
      delta: statDeltaOf(event),
      at: clock.now(),
    });
    return c.body(null, 204);
  });

  // ------------------------------------------------------------ consent

  /** Records the viewer's choice about optional analytics. Watching and questions never depend on it. */
  app.post(`${base}/consent`, async (c) => {
    const { share } = await lookup(c);
    // Denial after the screening has ended still erases history. Allow, playback and events stay closed.
    // Unknown and dead tokens both HMAC the cookie and look up a withdrawal, the unknown one under a dummy id.
    if (share === null || shareState(share, clock.now()) !== 'active') {
      const session = await viewers.findSessionForWithdrawal(
        db,
        await viewerHashes(c),
        share?.id ?? UNKNOWN_SHARE_ID,
      );
      if (!session) throw new AppError('unauthenticated', 'Verify your email to continue');
      const body = await parseJson(c, ViewerConsentBody);
      if (body.analytics) throw new AppError('gone', 'This screening has ended');
      await rooms.recordConsent(db, {
        viewerId: session.viewerId,
        analytics: false,
        policyVersion: body.policyVersion,
        at: clock.now(),
      });
      return c.json({ analytics: false, policyVersion: body.policyVersion });
    }
    const session = await viewers.findSession(db, await viewerHashes(c), share.id, clock.now());
    if (!session) throw new AppError('unauthenticated', 'Verify your email to continue');
    const body = await parseJson(c, ViewerConsentBody);
    // A domain lock added after they verified still lets them erase. Allow, playback and events stay closed.
    if (!(await mayOpen(share, session.email))) {
      if (body.analytics) throw accessLimited();
      await rooms.recordConsent(db, {
        viewerId: session.viewerId,
        analytics: false,
        policyVersion: body.policyVersion,
        at: clock.now(),
      });
      return c.json({ analytics: false, policyVersion: body.policyVersion });
    }
    // A withdrawal is not part of the allow budget. Spending that budget must not block it.
    if (body.analytics) await enforceConsentLimit(deps.rateLimiter, session.viewerId);
    await rooms.recordConsent(db, {
      viewerId: session.viewerId,
      analytics: body.analytics,
      policyVersion: body.policyVersion,
      at: clock.now(),
    });
    return c.json({ analytics: body.analytics, policyVersion: body.policyVersion });
  });

  // ------------------------------------------------------------ questions

  const presentQuestion = (q: Awaited<ReturnType<typeof rooms.questionsOfViewer>>[number]) => ({
    id: q.id,
    videoId: q.videoId,
    videoTitle: q.videoTitle,
    body: q.body,
    status: q.status,
    answer: q.answer,
    answeredAt: q.answeredAt,
    resolvedAt: q.resolvedAt,
    createdAt: q.createdAt,
  });

  /** The viewer's own questions on this link: other viewers of the same link never see them. */
  app.get(`${base}/questions`, async (c) => {
    const { share, session } = await viewerContext(c);
    const items = await rooms.questionsOfViewer(db, share.id, session.viewerId);
    const [rights, gate] = await Promise.all([
      rooms.rightsFor(
        db,
        items.flatMap((q) => (q.videoId ? [q.videoId] : [])),
      ),
      shareGate(),
    ]);
    return c.json({
      items: items.map((q) => {
        const shown = presentQuestion(q);
        // The buyer's own words stay. The story's title does not, once rights no longer allow the link.
        if (q.videoId && !stillOpen(rights.get(q.videoId), gate)) {
          return { ...shown, videoId: null, videoTitle: null };
        }
        return shown;
      }),
    });
  });

  app.post(`${base}/questions`, async (c) => {
    const { share, session } = await viewerContext(c);
    await enforceQuestionLimit(deps.rateLimiter, session.viewerId);
    const body = await parseJson(c, ViewerQuestionBody);
    if (body.videoId !== undefined) {
      const item = await viewers.itemOf(db, share.id, body.videoId);
      const [rights, gate] = await Promise.all([
        item ? rooms.rightsOf(db, body.videoId) : Promise.resolve(null),
        shareGate(),
      ]);
      if (!item || !stillOpen(rights, gate)) {
        throw new AppError('validation', 'That video is not in this screening');
      }
    }
    const id = await rooms.askQuestion(db, {
      shareId: share.id,
      viewerId: session.viewerId,
      videoId: body.videoId ?? null,
      body: body.body,
      at: clock.now(),
    });
    if (id === null) {
      throw new AppError('conflict', 'You have many open questions here. Wait for answers first.');
    }
    return c.json({ id }, 201);
  });

  /** The asking viewer confirms an answered question is resolved. */
  app.post(`${base}/questions/:questionId/resolve`, async (c) => {
    const { share, session } = await viewerContext(c);
    await enforceQuestionLimit(deps.rateLimiter, session.viewerId);
    const resolved = await rooms.resolveQuestion(db, {
      shareId: share.id,
      viewerId: session.viewerId,
      questionId: idParam(c, 'questionId'),
      at: clock.now(),
    });
    if (!resolved) throw new AppError('not_found', 'No answered question to resolve');
    return c.json({ id: idParam(c, 'questionId'), status: 'resolved' });
  });

  return app;
}
