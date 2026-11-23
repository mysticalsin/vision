import { eq, inArray, or, sql, type AnyColumn, type SQL } from 'drizzle-orm';
import type { Db } from '../client.js';
import {
  assumptionEntries,
  auditLog,
  buyerContentClock,
  calculatorOpens,
  championBriefs,
  devOutbox,
  notifications,
  otpChallenges,
  rateLimits,
  shareQuestions,
  shareRecipients,
  viewEvents,
  viewerConsents,
  viewerSessions,
  viewers,
} from '../schema.js';
import { auditInsert, type AuditEntry } from './audit.js';
import { forgetIds, listForSubject } from './upload-aborts.js';

/** What the erase writes in place of a person's address (and, for viewers, their domain). */
export const ERASED = 'erased';

/** The viewer rows of one address. Subqueries (not id lists) keep every statement inside D1's 100-parameter limit. */
const viewerIds = (email: string) => sql`(SELECT id FROM viewers WHERE email = ${email})`;

/**
 * Address matching that does not over-match other people (`ann@x.com` must not hit `joann@x.com`, `x.ann@x.com`
 * or `ann@x.com.au`): a hit needs no address character directly either side, and a dot only extends the address
 * when an address character follows it (so "ann@x.com." at the end of a sentence still matches).
 * `email` is already normalised (lower case).
 */
const ADDRESS_CHAR = 'a-z0-9_%+@-';
const addressPattern = (email: string) =>
  new RegExp(
    `(?<![${ADDRESS_CHAR}]|[${ADDRESS_CHAR}]\\.)${email.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![${ADDRESS_CHAR}]|\\.[${ADDRESS_CHAR}])`,
    'gi',
  );

/** SQL prefilter for free text and JSON columns: a superset of the true matches, narrowed in code by `redactStored`. */
const maybeMentions = (column: SQL | AnyColumn, email: string) =>
  sql`instr(lower(${column}), ${email}) > 0`;

/** Rate-limit keys end in the address (`otp:email:<email>`, `otp:viewer:<share>:<email>`) or are the address. */
const rateKeyMatches = (email: string) =>
  sql`(lower(${rateLimits.key}) = ${email} OR substr(lower(${rateLimits.key}), -(length(${email}) + 1)) = ':' || ${email})`;

/** The JSON value with every mention of the address replaced, in strings and in object keys; null when none. */
function redactJson(value: unknown, email: string): unknown {
  let changed = false;
  const sub = (text: string) => {
    const next = text.replace(addressPattern(email), ERASED);
    if (next !== text) changed = true;
    return next;
  };
  const walk = (v: unknown): unknown => {
    if (typeof v === 'string') return sub(v);
    if (Array.isArray(v)) return v.map(walk);
    if (v && typeof v === 'object') {
      return Object.fromEntries(Object.entries(v).map(([k, x]) => [sub(k), walk(x)]));
    }
    return v;
  };
  const result = walk(value);
  return changed ? result : null;
}

/**
 * The stored text of a JSON column with the address replaced, or null when it holds no whole-address mention.
 * Decided on the parsed value (so an address after "\n" or inside a key counts); text that is not valid JSON is
 * treated as one plain string.
 */
function redactStored(text: string | null, email: string): string | null {
  if (text === null) return null;
  let value: unknown = text;
  let isJson = true;
  try {
    value = JSON.parse(text);
  } catch {
    isJson = false;
  }
  const out = redactJson(value, email);
  if (out === null) return null;
  return isJson ? JSON.stringify(out) : String(out);
}

/** Deletes rows by id in batches of at most PAGE ids (D1 allows 100 bound parameters per statement: 90 here). */
async function deleteByIds(
  db: Db,
  table: typeof notifications | typeof devOutbox,
  idColumn: AnyColumn,
  ids: string[],
): Promise<void> {
  for (let i = 0; i < ids.length; i += PAGE) {
    const page = ids.slice(i, i + PAGE);
    const statements = [];
    for (let j = 0; j < page.length; j += 90) {
      statements.push(db.delete(table).where(inArray(idColumn, page.slice(j, j + 90))));
    }
    const [first, ...rest] = statements;
    if (first) await db.batch([first, ...rest]);
  }
}

/** Rows read per round trip, and rows rewritten or deleted per batch. */
const PAGE = 200;

/** Notifications and audit rows that really mention the address, keyset-paged by id. */
async function* hits<T extends { id: string; json: string | null }>(
  page: (after: string) => Promise<T[]>,
  email: string,
): AsyncGenerator<T[]> {
  let after = '';
  for (;;) {
    const rows = await page(after);
    const found = rows.filter((r) => redactStored(r.json, email) !== null);
    if (found.length > 0) yield found;
    const last = rows[rows.length - 1];
    if (rows.length < PAGE || !last) return;
    after = last.id;
  }
}
const notificationHits = (db: Db, email: string) =>
  hits(
    (after) =>
      db.all<{ id: string; kind: string; json: string | null }>(
        sql`SELECT id, kind, payload AS json FROM notifications WHERE id > ${after} AND ${maybeMentions(sql.raw('payload'), email)} ORDER BY id LIMIT ${PAGE}`,
      ),
    email,
  );
const auditHits = (db: Db, email: string) =>
  hits(
    (after) =>
      db.all<{ id: string; action: string; json: string | null }>(
        sql`SELECT id, action, metadata AS json FROM audit_log WHERE id > ${after} AND ${maybeMentions(sql.raw('metadata'), email)} ORDER BY id LIMIT ${PAGE}`,
      ),
    email,
  );
async function collect<T>(gen: AsyncGenerator<T[]>): Promise<T[]> {
  const all: T[] = [];
  for await (const rows of gen) all.push(...rows);
  return all;
}

/** Everything held about one external email address. Never includes OTP code hashes or other people's data. */
export async function exportFor(db: Db, email: string) {
  const [
    viewers,
    viewEvents,
    viewStats,
    shareRecipients,
    otpChallenges,
    rateLimitKeys,
    notifications,
    auditMentions,
    questions,
    consents,
  ] = await Promise.all([
    db.all<{
      id: string;
      shareId: string;
      shareTitle: string | null;
      origin: string;
      firstVerifiedAt: number;
      lastSeenAt: number;
    }>(sql`SELECT v.id AS id, v.share_id AS shareId, s.title AS shareTitle, v.origin AS origin,
                    v.first_verified_at AS firstVerifiedAt, v.last_seen_at AS lastSeenAt
             FROM viewers v JOIN shares s ON s.id = v.share_id
             WHERE v.email = ${email} ORDER BY v.first_verified_at, v.id`),
    db.all<{
      id: string;
      shareId: string;
      viewerId: string;
      videoId: string;
      type: string;
      positionMs: number;
      watchedMs: number;
      createdAt: number;
    }>(sql`SELECT id, share_id AS shareId, viewer_id AS viewerId, video_id AS videoId, type,
                    position_ms AS positionMs, watched_ms AS watchedMs, created_at AS createdAt
             FROM view_events WHERE viewer_id IN ${viewerIds(email)} ORDER BY created_at, id`),
    db.all<{
      shareId: string;
      viewerId: string;
      videoId: string;
      opens: number;
      plays: number;
      watchedMs: number;
      maxPositionMs: number;
      completed: number;
      lastAt: number;
    }>(sql`SELECT share_id AS shareId, viewer_id AS viewerId, video_id AS videoId, opens, plays,
                    watched_ms AS watchedMs, max_position_ms AS maxPositionMs, completed, last_at AS lastAt
             FROM view_stats WHERE viewer_id IN ${viewerIds(email)} ORDER BY share_id, video_id`),
    db.all<{ shareId: string; shareTitle: string | null; invitedAt: number }>(
      sql`SELECT r.share_id AS shareId, s.title AS shareTitle, r.invited_at AS invitedAt
            FROM share_recipients r JOIN shares s ON s.id = r.share_id
            WHERE r.email = ${email} ORDER BY r.invited_at, r.share_id`,
    ),
    db.all<{
      id: string;
      purpose: string;
      createdAt: number;
      expiresAt: number;
      consumedAt: number | null;
    }>(sql`SELECT id, purpose, created_at AS createdAt, expires_at AS expiresAt, consumed_at AS consumedAt
             FROM otp_challenges WHERE email = ${email} ORDER BY created_at, id`),
    db.all<{ n: number }>(
      sql`SELECT COUNT(*) AS n FROM rate_limits WHERE ${rateKeyMatches(email)}`,
    ),
    collect(notificationHits(db, email)),
    collect(auditHits(db, email)),
    db.all<{
      id: string;
      shareId: string;
      body: string;
      status: string;
      answer: string | null;
      createdAt: number;
      answeredAt: number | null;
      resolvedAt: number | null;
    }>(sql`SELECT id, share_id AS shareId, body, status, answer, created_at AS createdAt,
                    answered_at AS answeredAt, resolved_at AS resolvedAt
             FROM share_questions WHERE viewer_id IN ${viewerIds(email)} ORDER BY created_at, id`),
    db.all<{ viewerId: string; analytics: number; policyVersion: string; decidedAt: number }>(
      sql`SELECT viewer_id AS viewerId, analytics, policy_version AS policyVersion, decided_at AS decidedAt
            FROM viewer_consents WHERE viewer_id IN ${viewerIds(email)} ORDER BY decided_at, id`,
    ),
  ]);
  return {
    viewers,
    viewEvents,
    viewStats: viewStats.map((s) => ({ ...s, completed: s.completed === 1 })),
    shareRecipients,
    otpChallenges,
    rateLimitKeys: rateLimitKeys[0]?.n ?? 0,
    notifications: notifications.map(({ id, kind }) => ({ id, kind })),
    auditMentions: auditMentions.map(({ id, action }) => ({ id, action })),
    questions,
    consents: consents.map((c) => ({ ...c, analytics: c.analytics === 1 })),
  };
}

/**
 * Erases everything held about `email`, in one atomic batch together with `audit` (which must not contain the
 * address). Returns how many viewer rows it anonymised.
 *
 * Viewer rows stay (same ids) with the address and domain replaced, so `view_stats` and every share total are
 * unchanged. Their `view_events` are deleted: the timeline of who watched what and when is personal data, the
 * totals are not. Their questions (with the answers given) and consent receipts are deleted too. Notifications that
 * quote the address are deleted; audit metadata that quotes it is rewritten in place.
 * Idempotent: a second run finds nothing to change.
 */
export async function erase(db: Db, email: string, audit: AuditEntry): Promise<number> {
  const [row] = await db.all<{ n: number }>(
    sql`SELECT COUNT(*) AS n FROM viewers WHERE email = ${email}`,
  );
  // Audit rows are kept (the log is a record) and rewritten in pages: one statement per row, at most PAGE rows
  // per batch, so a run costs about one query per matching row (such rows are rare: nothing writes addresses
  // into audit metadata today). Idempotent, so it runs ahead of the atomic batch below.
  for await (const rows of auditHits(db, email)) {
    const updates = rows.flatMap(({ id, json }) => {
      const metadata = redactStored(json, email);
      return metadata === null
        ? []
        : [
            db
              .update(auditLog)
              .set({ metadata: sql`${metadata}` })
              .where(eq(auditLog.id, id)),
          ];
    });
    const [first, ...rest] = updates;
    if (first) await db.batch([first, ...rest]);
  }
  // Notifications that quote the address (a forward alert names the viewer) are deleted page by page, before
  // the atomic batch (idempotent), so no batch grows with the number of rows.
  for await (const rows of notificationHits(db, email)) {
    await deleteByIds(
      db,
      notifications,
      notifications.id,
      rows.map((r) => r.id),
    );
  }
  // Outbox rows addressed to the person, or quoting the address in subject or body (development only).
  const outbox = await db
    .select()
    .from(devOutbox)
    .where(
      or(
        eq(devOutbox.toEmail, email),
        maybeMentions(
          sql`${devOutbox.subject} || ' ' || ${devOutbox.text} || ' ' || ${devOutbox.html}`,
          email,
        ),
      ),
    );
  await deleteByIds(
    db,
    devOutbox,
    devOutbox.id,
    outbox
      .filter(
        (m) =>
          m.toEmail === email ||
          [m.subject, m.text, m.html].some((t) => addressPattern(email).test(t)),
      )
      .map((m) => m.id),
  );

  // The uploader's id, or a key whose filename is the safe form of this address.
  // Abort of the multipart happens in the portal before this delete. A failed abort is not
  // written back: that would keep the subject's filename.
  const subjectAborts = await listForSubject(db, email);
  await forgetIds(
    db,
    subjectAborts.map((row) => row.id),
  );

  await db.batch([
    // Clocks first, while the content rows still name the keys. Then the content.
    db.delete(buyerContentClock).where(sql`
      (kind = 'question' AND key IN (SELECT viewer_id || ':' || id FROM share_questions WHERE viewer_id IN ${viewerIds(email)}))
      OR (kind = 'entry' AND key IN (SELECT share_id || ':' || viewer_id || ':' || assumption_id FROM assumption_entries WHERE viewer_id IN ${viewerIds(email)}))
      OR (kind = 'open' AND key IN (SELECT share_id || ':' || viewer_id FROM calculator_opens WHERE viewer_id IN ${viewerIds(email)}))
      OR (kind = 'brief' AND key IN (SELECT share_id || ':' || viewer_id FROM champion_briefs WHERE viewer_id IN ${viewerIds(email)}))
    `),
    db.delete(assumptionEntries).where(sql`${assumptionEntries.viewerId} IN ${viewerIds(email)}`),
    db.delete(calculatorOpens).where(sql`${calculatorOpens.viewerId} IN ${viewerIds(email)}`),
    db.delete(championBriefs).where(sql`${championBriefs.viewerId} IN ${viewerIds(email)}`),
    // Children first: these select by the viewers' address, which the update below replaces.
    db.delete(viewEvents).where(sql`${viewEvents.viewerId} IN ${viewerIds(email)}`),
    db.delete(viewerSessions).where(sql`${viewerSessions.viewerId} IN ${viewerIds(email)}`),
    db.delete(shareQuestions).where(sql`${shareQuestions.viewerId} IN ${viewerIds(email)}`),
    db.delete(viewerConsents).where(sql`${viewerConsents.viewerId} IN ${viewerIds(email)}`),
    // (share, email) is unique, so a second erased person in the same screening gets a suffixed marker.
    db
      .update(viewers)
      .set({
        email: sql`CASE WHEN EXISTS (SELECT 1 FROM viewers o WHERE o.share_id = ${viewers.shareId} AND o.email = ${ERASED})
                        THEN ${ERASED} || ':' || ${viewers.id} ELSE ${ERASED} END`,
        domain: ERASED,
      })
      .where(eq(viewers.email, email)),
    db.delete(shareRecipients).where(eq(shareRecipients.email, email)),
    db.delete(otpChallenges).where(eq(otpChallenges.email, email)),
    db.delete(rateLimits).where(rateKeyMatches(email)),
    auditInsert(db, audit),
  ]);
  return row?.n ?? 0;
}
