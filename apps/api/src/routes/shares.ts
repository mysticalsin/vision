import {
  AnswerQuestionBody,
  AppError,
  assertCan,
  can,
  createShareBodySchema,
  decryptShareToken,
  defaultShareTitle,
  encryptShareToken,
  enforceShareCreateLimit,
  IdSchema,
  meetingBrief,
  meetingBriefText,
  MailerDisabledError,
  newShareToken,
  normalizeShareBodyInput,
  PatchShareBody,
  ProblemTemplateBody,
  resolveExpiry,
  resolveRightsGate,
  rightsVerdict,
  ROOM_SETTING_KEYS,
  ShareListQuery,
  shareInviteEmail,
  shareState,
  summarizeViewers,
} from '@vision/core';
import { library, problemRoom, recordAudit, rooms, settingsRepo, shares } from '@vision/db';
import { Hono, type Context } from 'hono';
import { z } from 'zod';
import { auditFor } from '../admin-audit.js';
import type { AppDeps } from '../deps.js';
import { currentUser, requireUser } from '../middleware/auth.js';
import type { AppEnv } from '../types.js';
import { cursorOf, idParam, parseCursor, parseJson, parseQuery } from '../validate.js';

const TIMELINE_LIMIT = 200;
/** Viewers shown on the detail page, most recently seen first. Totals and completion cover all of them. */
const VIEWER_LIMIT = 500;
/** Questions shown on one screening's queue and brief, oldest first. */
const QUESTION_LIMIT = 500;

const PreflightQuery = z.object({
  videos: z
    .string()
    .transform((s) => s.split(','))
    .pipe(z.array(IdSchema).min(1).max(20)),
});

type EmailDelivery = 'sent' | 'dev-outbox' | 'disabled' | 'none' | 'failed' | 'partial';

interface InviteOutcome {
  emailDelivery: EmailDelivery;
  /** Recipients whose invitation was handed to the mailer. */
  invitedCount: number;
  failedRecipients: string[];
}

/** Screenings (staff side): create, list, analytics, change expiry, revoke. */
export function shareRoutes(deps: AppDeps): Hono<AppEnv> {
  const app = new Hono<AppEnv>();
  const { db, clock, config, mailer } = deps;

  app.use('/api/shares', requireUser);
  app.use('/api/shares/*', requireUser);

  /**
   * The share when the caller may see it: their own, or any with `share.read_all`. Anything else is a plain 404
   * (a member cannot tell another member's share from a missing one).
   */
  async function visibleShare(c: Context<AppEnv>) {
    const user = currentUser(c);
    const share = await shares.findPublicById(db, idParam(c, 'id'));
    const own = share?.createdBy === user.id;
    if (!share || !(own ? can(user, 'share.read_own') : can(user, 'share.read_all'))) {
      throw new AppError('not_found', 'Screening not found');
    }
    return share;
  }

  /** Like `visibleShare`, for changes: revoking/extending another user's share needs `share.revoke_any`. */
  async function changeableShare(c: Context<AppEnv>) {
    const user = currentUser(c);
    const share = await visibleShare(c);
    const own = share.createdBy === user.id;
    if (!can(user, own ? 'share.revoke_own' : 'share.revoke_any')) {
      throw new AppError('not_found', 'Screening not found');
    }
    return share;
  }

  const present = (share: NonNullable<Awaited<ReturnType<typeof shares.findPublicById>>>) => {
    const { creatorName, createdBy, ...rest } = share;
    return {
      ...rest,
      createdBy: { id: createdBy, name: creatorName },
      status: shareState(share, clock.now()),
    };
  };

  /** Each video's rights verdict for a NEW link under the current gate, in the order asked. */
  async function verdictsFor(videoIds: readonly string[], now: number) {
    const [gateValue, rights] = await Promise.all([
      settingsRepo.get(db, ROOM_SETTING_KEYS.rightsGate),
      rooms.rightsFor(db, videoIds),
    ]);
    const gate = resolveRightsGate(gateValue);
    return {
      gate,
      verdicts: videoIds.map((videoId) => {
        const row = rights.get(videoId);
        return {
          videoId,
          ...rightsVerdict(row ? rooms.factsOf(row) : null, gate, now),
          caveats: row?.caveats ?? null,
          reviewDueAt: row?.reviewDueAt ?? null,
          expiresAt: row?.expiresAt ?? null,
        };
      }),
    };
  }

  // ------------------------------------------------------------ create

  /** Whether invitations are emailed. The new-screening form uses this and must not guess. */
  app.get('/api/shares/delivery', (c) => {
    assertCan(currentUser(c), 'share.create');
    c.header('Cache-Control', 'no-store');
    return c.json({ mailer: config.mailer });
  });

  /** What the chooser shows before a screening is created: may each video go out, and as what. */
  app.get('/api/shares/preflight', async (c) => {
    assertCan(currentUser(c), 'share.create');
    const { videos: videoIds } = parseQuery(c, PreflightQuery);
    // Only published videos are judged: a member must learn nothing about the rest (not even that they exist).
    const published = new Set(
      (await shares.videosById(db, videoIds))
        .filter((v) => v.status === 'published')
        .map((v) => v.id),
    );
    const { gate, verdicts } = await verdictsFor(
      [...new Set(videoIds)].filter((id) => published.has(id)),
      clock.now(),
    );
    return c.json({
      gate,
      verdicts,
      unavailable: [...new Set(videoIds)].filter((id) => !published.has(id)),
    });
  });

  app.post('/api/shares', async (c) => {
    const user = currentUser(c);
    assertCan(user, 'share.create');
    await enforceShareCreateLimit(deps.rateLimiter, user.id);
    const now = clock.now();
    const body = await parseJson(
      c,
      z.preprocess(normalizeShareBodyInput, createShareBodySchema(now)) as z.ZodType<
        z.infer<ReturnType<typeof createShareBodySchema>>
      >,
    );
    const expiresAt = resolveExpiry(body.expiry, now);

    const found = new Map((await shares.videosById(db, body.videoIds)).map((v) => [v.id, v]));
    const unavailable = body.videoIds.filter((id) => found.get(id)?.status !== 'published');
    if (unavailable.length > 0) {
      throw new AppError('conflict', 'Only published videos can be shared', {
        videoIds: unavailable,
      });
    }

    const { verdicts } = await verdictsFor(body.videoIds, now);
    const rightsBlocked = verdicts.flatMap((v) =>
      v.block ? [{ videoId: v.videoId, reason: v.block }] : [],
    );
    if (rightsBlocked.length > 0) {
      throw new AppError('conflict', 'Some videos cannot be shared under their recorded rights', {
        rightsBlocked,
      });
    }
    const domainLock = body.domainLock && body.domainLock.length > 0 ? body.domainLock : null;
    const accessMode = body.access;

    const named = await shares.namedCustomersOf(db, body.videoIds);
    const namedCustomers = body.videoIds.flatMap((videoId) => {
      const names = named.filter((n) => n.videoId === videoId).map((n) => n.name);
      return names.length > 0 ? [{ videoId, customers: names }] : [];
    });
    const acknowledged = namedCustomers.length > 0 && body.acknowledgeNamedCustomers === true;
    if (namedCustomers.length > 0 && !acknowledged) {
      throw new AppError('conflict', 'This screening names customers', { namedCustomers });
    }

    const titles = body.videoIds.map((id) => found.get(id)?.title ?? '');
    const title = body.title?.trim() || defaultShareTitle(titles);
    const message = body.message?.trim() || null;
    const { token, tokenHash } = await newShareToken();

    const audit = (action: 'share.create' | 'share.named_ack', metadata: Record<string, unknown>) =>
      auditFor(deps, c, { action, targetType: 'share', targetId: '', metadata, at: now });
    const id = await shares.createScreening(db, {
      tokenHash,
      tokenEnc: await encryptShareToken(config.secrets.shareLinkKey, token),
      createdBy: user.id,
      title,
      message,
      expiresAt,
      watermark: body.watermark,
      namedAckAt: acknowledged ? now : null,
      domainLock,
      accessMode,
      createdAt: now,
      videoIds: body.videoIds,
      recipients: body.recipients,
      audits: [
        audit('share.create', {
          videoCount: body.videoIds.length,
          recipientCount: body.recipients.length,
          expiresAt,
          watermark: body.watermark,
          domainLockCount: domainLock?.length ?? 0,
          access: accessMode,
        }),
        ...(acknowledged
          ? [
              audit('share.named_ack', {
                videoIds: namedCustomers.map((n) => n.videoId),
              }),
            ]
          : []),
      ],
    });

    const url = `${config.appOrigin}/s/${token}`;
    const invites = await sendInvites(id, user.name ?? user.email, {
      recipients: body.recipients,
      videoCount: body.videoIds.length,
      message,
      link: url,
      expiresAt,
    });
    c.header('Cache-Control', 'no-store');
    return c.json({ id, url, ...invites }, 201);
  });

  /** After commit: the share exists whatever happens here. Logs never carry the link or an address. */
  async function sendInvites(
    shareId: string,
    senderName: string,
    o: {
      recipients: readonly string[];
      videoCount: number;
      message: string | null;
      link: string;
      expiresAt: number | null;
    },
  ): Promise<InviteOutcome> {
    if (o.recipients.length === 0) {
      return { emailDelivery: 'none', invitedCount: 0, failedRecipients: [] };
    }
    const mail = shareInviteEmail({
      appOrigin: config.appOrigin,
      senderName,
      videoCount: o.videoCount,
      message: o.message,
      link: o.link,
      expiresAt: o.expiresAt,
    });
    const results = await Promise.allSettled(
      o.recipients.map((to) => mailer.send({ to, ...mail })),
    );
    const failures = results.flatMap((r, i) =>
      r.status === 'rejected' ? [{ to: o.recipients[i] ?? '', reason: r.reason as unknown }] : [],
    );
    const failedRecipients = failures.map((f) => f.to);
    const invitedCount = o.recipients.length - failures.length;
    if (failures.some((f) => f.reason instanceof MailerDisabledError)) {
      return { emailDelivery: 'disabled', invitedCount: 0, failedRecipients: [] };
    }
    if (failures.length > 0) {
      console.error(
        'shares: invite delivery failed',
        JSON.stringify({
          shareId,
          failed: failures.length,
          of: o.recipients.length,
          error: failures[0]?.reason instanceof Error ? failures[0].reason.name : 'unknown',
        }),
      );
      return {
        emailDelivery: invitedCount === 0 ? 'failed' : 'partial',
        invitedCount,
        failedRecipients,
      };
    }
    return {
      emailDelivery: config.mailer === 'dev-outbox' ? 'dev-outbox' : 'sent',
      invitedCount,
      failedRecipients: [],
    };
  }

  // ------------------------------------------------------------ list

  app.get('/api/shares', async (c) => {
    const user = currentUser(c);
    const q = parseQuery(c, ShareListQuery);
    assertCan(user, q.scope === 'all' ? 'share.read_all' : 'share.read_own');
    const cursor = parseCursor(q.cursor);
    const now = clock.now();
    const page = await shares.list(db, {
      limit: q.limit,
      now,
      status: q.status,
      cursor,
      ...(q.scope === 'mine'
        ? { createdBy: user.id }
        : q.createdBy
          ? { createdBy: q.createdBy }
          : {}),
    });
    return c.json({
      items: page.items.map((s) => ({
        id: s.id,
        title: s.title,
        createdBy: { id: s.createdBy, name: s.creatorName },
        createdAt: s.createdAt,
        expiresAt: s.expiresAt,
        revokedAt: s.revokedAt,
        flaggedAt: s.flaggedAt,
        status: shareState(s, now),
        itemCount: s.itemCount,
        viewerCount: s.viewerCount,
        opens: s.opens,
        plays: s.plays,
      })),
      nextCursor: cursorOf(page.nextCursor),
    });
  });

  // ------------------------------------------------------------ detail

  app.get('/api/shares/:id', async (c) => {
    const share = await visibleShare(c);
    const [items, viewerRows, totals, timeline] = await Promise.all([
      shares.itemsOf(db, share.id),
      shares.viewersOf(db, share.id, VIEWER_LIMIT + 1),
      shares.totalsOf(db, share.id),
      shares.timelineOf(db, share.id, TIMELINE_LIMIT),
    ]);
    const viewersTruncated = viewerRows.length > VIEWER_LIMIT;
    const shown = viewerRows.slice(0, VIEWER_LIMIT);
    const [stats, completion] = await Promise.all([
      shares.viewStatsFor(
        db,
        share.id,
        shown.map((v) => v.id),
      ),
      // After the four reads above, so this stays within D1's six simultaneous connections.
      shares.completionOf(
        db,
        share.id,
        items.map((i) => i.videoId),
      ),
    ]);
    const viewers = summarizeViewers(
      shown,
      stats,
      new Map(items.map((i) => [i.videoId, i.durationMs])),
    );
    let problemMetric: { error: true } | Awaited<ReturnType<typeof problemRoom.roomMetric>>;
    let briefs: Awaited<ReturnType<typeof problemRoom.briefsFor>> = [];
    try {
      problemMetric = await problemRoom.roomMetric(db, share.id, clock.now());
      briefs = await problemRoom.briefsFor(db, share.id);
    } catch {
      problemMetric = { error: true };
    }
    return c.json({
      share: present(share),
      items: items.map((i) => {
        const available = i.status === 'published';
        return {
          videoId: i.videoId,
          title: i.title,
          posterUrl: available && i.posterKey ? library.posterUrlOf(i.videoId) : null,
          status: available ? 'available' : 'unavailable',
        };
      }),
      viewers: viewers.map((viewer, index) => ({ ...viewer, id: shown[index]?.id })),
      viewersTruncated,
      totals: { ...totals, averageCompletion: completion.average },
      videoCompletion: completion.byVideo,
      timeline: timeline.map((t) => ({
        email: t.email,
        type: t.type,
        videoId: t.videoId,
        at: t.at,
      })),
      problemMetric,
      briefs,
    });
  });

  // ------------------------------------------------------------ link

  /**
   * The screening's link again, for its creator or an admin (anyone else: 404, like the detail). The token is kept
   * sealed (AES-GCM); every view is audited by share id only, and the link is never logged or cached.
   */
  app.get('/api/shares/:id/link', async (c) => {
    const share = await visibleShare(c);
    if (share.revokedAt !== null) throw new AppError('gone', 'This screening has been revoked');
    const sealed = await shares.tokenEncOf(db, share.id);
    const token = sealed ? await decryptShareToken(config.secrets.shareLinkKey, sealed) : null;
    if (!token) throw new AppError('not_found', 'link_unavailable');
    await recordAudit(
      db,
      auditFor(deps, c, { action: 'share.link_view', targetType: 'share', targetId: share.id }),
    );
    c.header('Cache-Control', 'no-store');
    return c.json({ url: `${config.appOrigin}/s/${token}` });
  });

  // ------------------------------------------------------------ change

  app.patch('/api/shares/:id', async (c) => {
    const user = currentUser(c);
    const share = await changeableShare(c);
    const now = clock.now();
    const body = await parseJson(c, PatchShareBody);
    let expiresAt = share.expiresAt;
    if (body.expiry) {
      expiresAt = resolveExpiry(body.expiry, now);
      const applied = await shares.setExpiry(db, {
        shareId: share.id,
        expiresAt,
        audit: auditFor(deps, c, {
          action: 'share.extend',
          targetType: 'share',
          targetId: share.id,
          metadata: { from: share.expiresAt, to: expiresAt, by: user.id },
          at: now,
        }),
      });
      if (!applied) throw new AppError('conflict', 'This screening has been revoked');
    }
    // Public cannot keep an organisation lock. The explicit change drops it.
    // Email leaves whatever lock is still stored (none, after a public period).
    let domainLock = share.domainLock;
    if (body.access) {
      domainLock = body.access === 'public' ? null : share.domainLock;
      const applied = await shares.setAccess(db, {
        shareId: share.id,
        accessMode: body.access,
        domainLock,
        audit: auditFor(deps, c, {
          action: 'share.access',
          targetType: 'share',
          targetId: share.id,
          metadata: {
            from: share.accessMode,
            to: body.access,
            domainLockCleared: body.access === 'public' && (share.domainLock?.length ?? 0) > 0,
            by: user.id,
          },
          at: now,
        }),
      });
      if (!applied) throw new AppError('conflict', 'This screening has been revoked');
    }
    return c.json({
      id: share.id,
      ...(body.expiry
        ? { expiresAt, status: shareState({ expiresAt, revokedAt: null }, now) }
        : {}),
      ...(body.access ? { accessMode: body.access, domainLock } : {}),
    });
  });

  app.post('/api/shares/:id/revoke', async (c) => {
    const share = await changeableShare(c);
    const now = clock.now();
    await shares.revoke(db, {
      shareId: share.id,
      at: now,
      audit: auditFor(deps, c, {
        action: 'share.revoke',
        targetType: 'share',
        targetId: share.id,
        at: now,
      }),
    });
    const current = await shares.findPublicById(db, share.id);
    return c.json({ id: share.id, revokedAt: current?.revokedAt ?? now });
  });

  // ------------------------------------------------------------ questions and meeting memory

  /** Every viewer question on the screening, grouped into a brief for the next meeting. Same access as the detail. */
  app.get('/api/shares/:id/questions', async (c) => {
    const share = await visibleShare(c);
    const rows = await rooms.questionsOfShare(db, share.id, QUESTION_LIMIT + 1);
    const shown = rows.slice(0, QUESTION_LIMIT);
    const brief = meetingBrief(
      shown.map((q) => ({
        id: q.id,
        askedBy: q.askedBy,
        videoTitle: q.videoTitle,
        body: q.body,
        status: q.status,
        answer: q.answer,
        createdAt: q.createdAt,
      })),
    );
    return c.json({
      items: shown,
      truncated: rows.length > QUESTION_LIMIT,
      brief: {
        open: brief.open.length,
        awaitingConfirmation: brief.awaitingConfirmation.length,
        resolved: brief.resolved.length,
        text: meetingBriefText(share.title ?? 'Screening', brief),
      },
    });
  });

  /** Answers while the row still has the status the caller loaded. Same access as revoking. */
  app.post('/api/shares/:id/questions/:questionId/answer', async (c) => {
    const user = currentUser(c);
    const share = await changeableShare(c);
    const questionId = idParam(c, 'questionId');
    const { answer, status } = await parseJson(c, AnswerQuestionBody);
    const now = clock.now();
    const applied = await rooms.answerQuestion(
      db,
      {
        shareId: share.id,
        questionId,
        answer,
        by: user.id,
        at: now,
        audit: auditFor(deps, c, {
          action: 'share.question_answer',
          targetType: 'share',
          targetId: share.id,
          metadata: { questionId },
          at: now,
        }),
      },
      status,
    );
    if (!applied) throw new AppError('not_found', 'No open question to answer');
    return c.json({ id: questionId, status: 'answered', answeredAt: now });
  });

  app.post('/api/shares/:id/problem-template', async (c) => {
    const user = currentUser(c);
    const share = await changeableShare(c);
    const body = await parseJson(c, ProblemTemplateBody);
    const now = clock.now();
    await problemRoom.approveTemplate(db, {
      shareId: share.id,
      name: body.name,
      statement: body.statement,
      assumptions: body.assumptions,
      by: user.id,
      at: now,
      audit: auditFor(deps, c, {
        action: 'problem.approve',
        targetType: 'share',
        targetId: share.id,
        metadata: { shareId: share.id },
        at: now,
      }),
    });
    return c.json({ approved: true });
  });

  app.post('/api/shares/:id/problem-proof', async (c) => {
    const user = currentUser(c);
    const share = await changeableShare(c);
    const body = await parseJson(c, z.object({ videoId: IdSchema }));
    const now = clock.now();
    const gate = resolveRightsGate(await settingsRepo.get(db, ROOM_SETTING_KEYS.rightsGate));
    await problemRoom.bindProof(db, {
      shareId: share.id,
      videoId: body.videoId,
      by: user.id,
      at: now,
      gate,
      audit: auditFor(deps, c, {
        action: 'problem.bind',
        targetType: 'share',
        targetId: share.id,
        metadata: { shareId: share.id, videoId: body.videoId },
        at: now,
      }),
    });
    return c.json({ bound: true });
  });

  app.post('/api/shares/:id/briefs/:viewerId/release', async (c) => {
    const user = currentUser(c);
    const share = await changeableShare(c);
    const viewerId = idParam(c, 'viewerId');
    const now = clock.now();
    await problemRoom.releaseBrief(db, {
      shareId: share.id,
      viewerId,
      by: user.id,
      at: now,
      audit: auditFor(deps, c, {
        action: 'problem.release',
        targetType: 'share',
        targetId: share.id,
        metadata: { shareId: share.id, viewerId },
        at: now,
      }),
    });
    return c.json({ released: true });
  });

  return app;
}
