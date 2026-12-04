import {
  caseFold,
  constantTimeEqual,
  foldIdentity,
  knowledgeOriginalKey,
  knowledgeTextKey,
  stableId,
  UPLOAD_TENANT_ID,
} from '@vision/core';
import { and, eq, inArray, sql, type AnyColumn } from 'drizzle-orm';
import type { Db } from '../client.js';
import {
  assumptionEntries,
  auditLog,
  buyerContentClock,
  calculatorOpens,
  championBriefs,
  customers,
  detections,
  devOutbox,
  knowledgeChunks,
  notifications,
  otpChallenges,
  privacyEraseJobs,
  rateLimits,
  shareQuestions,
  shareRecipients,
  searchChunks,
  shares,
  sourceFiles,
  sourceItems,
  uploads,
  videoAnalysis,
  videoVersions,
  videos,
  viewEvents,
  viewerConsents,
  viewerSessions,
  viewers,
} from '../schema.js';
import type { AuditEntry } from './audit.js';
import { forgetIds, listForSubject } from './upload-aborts.js';

/** What the erase writes in place of a person's address (and, for viewers, their domain). */
export const ERASED = 'erased';

/** Characters of stored text kept on each side of an address match in an export excerpt. */
export const PRIVACY_EXCERPT_RADIUS = 32;

/**
 * How long a finished erase job is kept so a repeat of the same address still finds it.
 * A job whose completed time is exactly this old is deleted (`<=`).
 */
export const PRIVACY_ERASE_JOB_KEEP_MS = 24 * 60 * 60 * 1000;

/**
 * How long an open job, or a finished job with no completed time, is kept.
 * After this the stored R2 keys are gone and a retry cannot replay them.
 */
export const PRIVACY_ERASE_OPEN_JOB_MAX_MS = 7 * PRIVACY_ERASE_JOB_KEEP_MS;

/**
 * Public HKDF salt for the erase subkey. It is not secret. The pepper is the IKM.
 * Info is exactly `vision.privacy.erase.v1`.
 */
export const PRIVACY_ERASE_HKDF_SALT = 'vision.privacy.erase.salt.v1';
export const PRIVACY_ERASE_HKDF_INFO = 'vision.privacy.erase.v1';

const textEncoder = new TextEncoder();

function bytesToHex(bytes: Uint8Array): string {
  return [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/** HKDF-SHA-256 subkey of `OTP_PEPPER`. The raw pepper is never the HMAC key. */
async function eraseSubkey(pepper: string): Promise<CryptoKey> {
  const ikm = await crypto.subtle.importKey('raw', textEncoder.encode(pepper), 'HKDF', false, [
    'deriveKey',
  ]);
  return crypto.subtle.deriveKey(
    {
      name: 'HKDF',
      hash: 'SHA-256',
      salt: textEncoder.encode(PRIVACY_ERASE_HKDF_SALT),
      info: textEncoder.encode(PRIVACY_ERASE_HKDF_INFO),
    },
    ikm,
    { name: 'HMAC', hash: 'SHA-256', length: 256 },
    false,
    ['sign'],
  );
}

/**
 * Job key: HMAC-SHA256 under {@link eraseSubkey}, not under the raw pepper and not a plain SHA-256.
 * The address is trimmed, lowercased, and normalised ({@link foldIdentity}) before the HMAC.
 * The tenant is part of the message so two tenants do not share a key.
 */
export async function eraseJobKey(
  pepper: string,
  email: string,
  tenantId: string,
): Promise<string> {
  const key = await eraseSubkey(pepper);
  const mac = await crypto.subtle.sign(
    'HMAC',
    key,
    textEncoder.encode(`privacy.erase:${tenantId}:${foldIdentity(email)}`),
  );
  return bytesToHex(new Uint8Array(mac));
}

/**
 * Deletes finished jobs at or older than {@link PRIVACY_ERASE_JOB_KEEP_MS}, and open or
 * unfinished jobs at or older than {@link PRIVACY_ERASE_OPEN_JOB_MAX_MS}. One tenant per
 * statement: a failure for one tenant does not roll back or skip the others.
 */
export async function purgeFinishedEraseJobs(db: Db, now: number): Promise<void> {
  const finishedCutoff = now - PRIVACY_ERASE_JOB_KEEP_MS;
  const openCutoff = now - PRIVACY_ERASE_OPEN_JOB_MAX_MS;
  const tenants = await db.all<{ tenantId: string }>(
    sql`SELECT DISTINCT tenant_id AS tenantId FROM privacy_erase_jobs ORDER BY tenant_id`,
  );
  for (const { tenantId } of tenants) {
    try {
      await db.delete(privacyEraseJobs).where(
        and(
          eq(privacyEraseJobs.tenantId, tenantId),
          sql`(
            (${privacyEraseJobs.status} = 'complete' AND ${privacyEraseJobs.completedAt} IS NOT NULL AND ${privacyEraseJobs.completedAt} <= ${finishedCutoff})
            OR ((${privacyEraseJobs.status} = 'open' OR ${privacyEraseJobs.completedAt} IS NULL) AND ${privacyEraseJobs.startedAt} <= ${openCutoff})
          )`,
        ),
      );
    } catch {
      // Keep going. The next tenant is a separate statement.
    }
  }
}

/** The object store the erase deletes from. `delete` of a missing key must do nothing. */
export type PrivacyObjectStore = {
  delete(key: string): Promise<void>;
};

/** Viewer ids whose folded address equals `identity`. Compared in JavaScript, not with SQLite `lower()`. */
async function matchingViewerIds(db: Db, identity: string): Promise<string[]> {
  const rows = await collectPages((after) =>
    db.all<{ id: string; email: string }>(
      sql`SELECT id, email FROM viewers WHERE id > ${after} ORDER BY id LIMIT ${PAGE}`,
    ),
  );
  return rows.filter((row) => sameIdentity(row.email, identity)).map((row) => row.id);
}

/** `IN (...)` for ids already matched in JavaScript. Empty matches nothing. */
function idSet(ids: string[]) {
  return ids.length === 0 ? sql`(SELECT NULL WHERE 0)` : sql`(${inList(ids)})`;
}

function rateKeyMatchesIdentity(key: string, identity: string): boolean {
  const foldedKey = foldIdentity(key);
  const folded = foldIdentity(identity);
  return foldedKey === folded || foldedKey.endsWith(`:${folded}`);
}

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

function foldMapped(value: string): { source: string; folded: string; toOriginal: number[] } {
  const source = value.normalize('NFC');
  let folded = '';
  const toOriginal: number[] = [];
  for (let i = 0; i < source.length;) {
    const cp = source.codePointAt(i)!;
    const ch = String.fromCodePoint(cp);
    const piece = caseFold(ch);
    for (let k = 0; k < piece.length; k++) toOriginal.push(i);
    folded += piece;
    i += ch.length;
  }
  return { source, folded, toOriginal };
}

/** Whole-address spans of `identity` in `value`, measured on the NFC form of `value`. */
function identitySpans(
  value: string,
  identity: string,
): { source: string; ranges: { from: number; to: number }[] } | null {
  const needle = foldIdentity(identity);
  if (needle === '') return null;
  const mapped = foldMapped(value);
  const ranges: { from: number; to: number }[] = [];
  for (const match of mapped.folded.matchAll(addressPattern(needle))) {
    const start = match.index ?? 0;
    const end = start + match[0].length;
    const from = mapped.toOriginal[start] ?? mapped.source.length;
    const to =
      end >= mapped.toOriginal.length
        ? mapped.source.length
        : (mapped.toOriginal[end] ?? mapped.source.length);
    const prev = ranges[ranges.length - 1];
    if (prev && from <= prev.to) prev.to = Math.max(prev.to, to);
    else ranges.push({ from, to });
  }
  return ranges.length === 0 ? null : { source: mapped.source, ranges };
}

/** The NFC text with each whole-address match replaced, or null when there is no match. */
function replaceIdentity(value: string, identity: string): string | null {
  const found = identitySpans(value, identity);
  if (!found) return null;
  let out = '';
  let cursor = 0;
  for (const { from, to } of found.ranges) {
    if (from < cursor) continue;
    out += found.source.slice(cursor, from) + ERASED;
    cursor = to;
  }
  return out + found.source.slice(cursor);
}

function sameIdentity(stored: string, identity: string): boolean {
  return foldIdentity(stored) === foldIdentity(identity);
}

/** The JSON value with every mention of the address replaced, in strings and in object keys; null when none. */
function redactJson(value: unknown, email: string): unknown {
  let changed = false;
  const sub = (text: string) => {
    const next = replaceIdentity(text, email);
    if (next === null) return text;
    changed = true;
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

/**
 * The parts of `value` within {@link PRIVACY_EXCERPT_RADIUS} characters of each whole-address match,
 * with `…` where the stored text continues. Null when the value has no match. Overlapping windows are one part.
 */
function excerpt(value: string | null, email: string): string | null {
  if (value === null) return null;
  const found = identitySpans(value, email);
  if (!found) return null;
  const windows: { from: number; to: number }[] = [];
  for (const range of found.ranges) {
    const from = Math.max(0, range.from - PRIVACY_EXCERPT_RADIUS);
    const to = Math.min(found.source.length, range.to + PRIVACY_EXCERPT_RADIUS);
    const prev = windows[windows.length - 1];
    if (prev && from <= prev.to) prev.to = Math.max(prev.to, to);
    else windows.push({ from, to });
  }
  return windows
    .map(
      ({ from, to }) =>
        `${from > 0 ? '…' : ''}${found.source.slice(from, to)}${to < found.source.length ? '…' : ''}`,
    )
    .join(' ');
}

/** A screening title: the excerpt when it quotes the address, otherwise the label of the subject's own row. */
function rowLabel(value: string | null, email: string): string | null {
  if (value === null) return null;
  return excerpt(value, email) ?? value;
}

/** Rows read per round trip. */
const PAGE = 200;

/** Bound parameters per statement. D1 allows 100. */
const BIND = 90;

type Statement = Parameters<Db['batch']>[0][number];

function slices<T>(items: T[], size = BIND): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

function inList(ids: string[]) {
  return sql.join(
    ids.map((id) => sql`${id}`),
    sql`, `,
  );
}

/** One DELETE per slice, so a statement stays inside the parameter limit. Nothing is committed here. */
function deleteStatements(
  db: Db,
  table: typeof notifications | typeof devOutbox | typeof otpChallenges,
  idColumn: AnyColumn,
  ids: string[],
): Statement[] {
  return slices(ids).map((ids) => db.delete(table).where(inArray(idColumn, ids)));
}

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
        sql`SELECT id, kind, payload AS json FROM notifications WHERE id > ${after} ORDER BY id LIMIT ${PAGE}`,
      ),
    email,
  );
const auditHits = (db: Db, email: string) =>
  hits(
    (after) =>
      db.all<{ id: string; action: string; json: string | null }>(
        sql`SELECT id, action, metadata AS json FROM audit_log WHERE id > ${after} ORDER BY id LIMIT ${PAGE}`,
      ),
    email,
  );
async function collect<T>(gen: AsyncGenerator<T[]>): Promise<T[]> {
  const all: T[] = [];
  for await (const rows of gen) all.push(...rows);
  return all;
}

async function collectPages<T extends { id: string }>(
  page: (after: string) => Promise<T[]>,
): Promise<T[]> {
  const rows: T[] = [];
  let after = '';
  for (;;) {
    const pageRows = await page(after);
    rows.push(...pageRows);
    const last = pageRows[pageRows.length - 1];
    if (pageRows.length < PAGE || !last) return rows;
    after = last.id;
  }
}

/** The replacement text when `value` quotes the address, or undefined when it does not. */
function replaced(value: string | null, email: string): string | undefined {
  const next = redactStored(value, email);
  return next === null ? undefined : next;
}

type ShareText = { id: string; title: string | null; message: string | null };

async function shareTexts(db: Db, email: string): Promise<ShareText[]> {
  const rows = await collectPages((after) =>
    db.all<ShareText>(sql`
      SELECT id, title, message FROM shares
      WHERE id > ${after}
      ORDER BY id LIMIT ${PAGE}
    `),
  );
  return rows.filter(
    (row) => replaced(row.title, email) !== undefined || replaced(row.message, email) !== undefined,
  );
}

type ChunkText = {
  id: string;
  itemId: string;
  heading: string | null;
  text: string;
  adapter: string;
  tenantId: string;
};

async function chunkTexts(db: Db, email: string, tenantId: string): Promise<ChunkText[]> {
  const rows = await collectPages((after) =>
    db.all<ChunkText>(sql`
      SELECT c.id AS id, c.item_id AS itemId, c.heading AS heading, c.text AS text,
             i.adapter AS adapter, i.tenant_id AS tenantId
      FROM knowledge_chunks c
      JOIN source_items i ON i.id = c.item_id
      WHERE c.id > ${after} AND i.tenant_id = ${tenantId}
      ORDER BY c.id LIMIT ${PAGE}
    `),
  );
  return rows.filter(
    (row) => replaced(row.heading, email) !== undefined || replaced(row.text, email) !== undefined,
  );
}

type SourceFields = {
  id: string;
  tenantId: string;
  adapter: string;
  author: string | null;
  client: string | null;
  title: string;
};

async function sourceFields(db: Db, email: string, tenantId: string): Promise<SourceFields[]> {
  const rows = await collectPages((after) =>
    db.all<SourceFields>(sql`
      SELECT id, tenant_id AS tenantId, adapter, author, client, title
      FROM source_items
      WHERE id > ${after} AND tenant_id = ${tenantId}
      ORDER BY id LIMIT ${PAGE}
    `),
  );
  return rows.filter(
    (row) =>
      replaced(row.author, email) !== undefined ||
      replaced(row.client, email) !== undefined ||
      replaced(row.title, email) !== undefined,
  );
}

type OwnedUpload = { id: string; adapter: string; tenantId: string };

/**
 * Uploaded items in `tenantId` whose owner is this identity, even when the text does not quote it.
 * Uploading a file, or being quoted in it, does not make it this person's object.
 */
async function ownedUploads(db: Db, email: string, tenantId: string): Promise<OwnedUpload[]> {
  const rows = await db.all<OwnedUpload & { email: string | null }>(sql`
    SELECT i.id AS id, i.adapter AS adapter, i.tenant_id AS tenantId, owner.email AS email
    FROM source_items i
    LEFT JOIN users owner ON owner.id = i.owner_user_id
    WHERE i.adapter = 'upload' AND i.tenant_id = ${tenantId}
    ORDER BY i.id
  `);
  return rows
    .filter((row) => row.email !== null && sameIdentity(row.email, email))
    .map(({ id, adapter, tenantId: rowTenant }) => ({ id, adapter, tenantId: rowTenant }));
}

/**
 * R2 keys for an uploaded item this identity owns in `tenantId`. A quote in someone else's file,
 * or a file this identity only uploaded, does not delete that object.
 */
function knowledgeObjects(
  owned: OwnedUpload[],
  tenantId: string,
): { itemId: string; keys: string[] }[] {
  return owned
    .filter((item) => item.adapter === 'upload' && item.tenantId === tenantId)
    .map((item) => ({
      itemId: item.id,
      keys: [knowledgeOriginalKey(item.id), knowledgeTextKey(item.id)],
    }))
    .sort((a, b) => a.itemId.localeCompare(b.itemId));
}

type TextHit = { id: string; value: string | null };

/** Rows whose column quotes the address, with the replacement text and the export excerpt. */
async function columnHits(
  db: Db,
  email: string,
  read: (after: string) => Promise<TextHit[]>,
): Promise<{ id: string; next: string; excerpt: string }[]> {
  const rows = await collectPages(read);
  return rows.flatMap((row) => {
    const next = replaced(row.value, email);
    const clipped = excerpt(row.value, email);
    return next === undefined || clipped === null ? [] : [{ id: row.id, next, excerpt: clipped }];
  });
}

const filenameHits = (db: Db, email: string) =>
  columnHits(db, email, (after) =>
    db.all<TextHit>(sql`
      SELECT id, filename AS value FROM uploads
      WHERE id > ${after}
      ORDER BY id LIMIT ${PAGE}
    `),
  );
const sourceFileNameHits = (db: Db, email: string) =>
  columnHits(db, email, (after) =>
    db.all<TextHit>(sql`
      SELECT id, name AS value FROM source_files
      WHERE id > ${after}
      ORDER BY id LIMIT ${PAGE}
    `),
  );
const videoTitleHits = (db: Db, email: string) =>
  columnHits(db, email, (after) =>
    db.all<TextHit>(sql`
      SELECT id, title AS value FROM videos
      WHERE id > ${after}
      ORDER BY id LIMIT ${PAGE}
    `),
  );
const customerNameHits = (db: Db, email: string) =>
  columnHits(db, email, (after) =>
    db.all<TextHit>(sql`
      SELECT id, name AS value FROM customers
      WHERE id > ${after}
      ORDER BY id LIMIT ${PAGE}
    `),
  );
const versionSourceNameHits = (db: Db, email: string) =>
  columnHits(db, email, (after) =>
    db.all<TextHit>(sql`
      SELECT id, source_name AS value FROM video_versions
      WHERE id > ${after} AND source_name IS NOT NULL
      ORDER BY id LIMIT ${PAGE}
    `),
  );

function redactionStatements(
  hits: { id: string; next: string }[],
  write: (id: string, value: string) => Statement,
): Statement[] {
  return hits.map((hit) => write(hit.id, hit.next));
}

/**
 * Everything held about one external email address. The address is trimmed and lowercased first.
 * Own rows are returned in full. Free text that can hold someone else's words is an excerpt of
 * {@link PRIVACY_EXCERPT_RADIUS} characters on either side of each match. Never includes OTP code hashes.
 */
export async function exportFor(db: Db, email: string, tenantId = UPLOAD_TENANT_ID) {
  email = foldIdentity(email);
  const viewerIds = await matchingViewerIds(db, email);
  const viewersIn = idSet(viewerIds);
  const hasViewers = viewerIds.length > 0;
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
    assumptionEntries,
    championBriefs,
    calculatorOpens,
    shareTextRows,
    chunkRows,
    sourceRows,
    ownedRows,
    filenames,
    sourceFileNames,
    videoTitles,
    customerNames,
    versionSourceNames,
  ] = await Promise.all([
    hasViewers
      ? db.all<{
          id: string;
          shareId: string;
          shareTitle: string | null;
          origin: string;
          firstVerifiedAt: number;
          lastSeenAt: number;
        }>(sql`SELECT v.id AS id, v.share_id AS shareId, s.title AS shareTitle, v.origin AS origin,
                    v.first_verified_at AS firstVerifiedAt, v.last_seen_at AS lastSeenAt
             FROM viewers v JOIN shares s ON s.id = v.share_id
             WHERE v.id IN ${viewersIn} ORDER BY v.first_verified_at, v.id`)
      : Promise.resolve([]),
    hasViewers
      ? db.all<{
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
             FROM view_events WHERE viewer_id IN ${viewersIn} ORDER BY created_at, id`)
      : Promise.resolve([]),
    hasViewers
      ? db.all<{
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
             FROM view_stats WHERE viewer_id IN ${viewersIn} ORDER BY share_id, video_id`)
      : Promise.resolve([]),
    (async () => {
      const rows = await db.all<{
        email: string;
        shareId: string;
        shareTitle: string | null;
        invitedAt: number;
      }>(sql`SELECT r.email AS email, r.share_id AS shareId, s.title AS shareTitle, r.invited_at AS invitedAt
              FROM share_recipients r JOIN shares s ON s.id = r.share_id
              ORDER BY r.invited_at, r.share_id`);
      return rows
        .filter((row) => sameIdentity(row.email, email))
        .map(({ shareId, shareTitle, invitedAt }) => ({ shareId, shareTitle, invitedAt }));
    })(),
    (async () => {
      const rows = await db.all<{
        id: string;
        email: string;
        purpose: string;
        createdAt: number;
        expiresAt: number;
        consumedAt: number | null;
      }>(sql`SELECT id, email, purpose, created_at AS createdAt, expires_at AS expiresAt, consumed_at AS consumedAt
             FROM otp_challenges ORDER BY created_at, id`);
      return rows
        .filter((row) => sameIdentity(row.email, email))
        .map(({ id, purpose, createdAt, expiresAt, consumedAt }) => ({
          id,
          purpose,
          createdAt,
          expiresAt,
          consumedAt,
        }));
    })(),
    (async () => {
      const rows = await collectPages((after) =>
        db.all<{ id: string }>(
          sql`SELECT key AS id FROM rate_limits WHERE key > ${after} ORDER BY key LIMIT ${PAGE}`,
        ),
      );
      return [{ n: rows.filter((row) => rateKeyMatchesIdentity(row.id, email)).length }];
    })(),
    collect(notificationHits(db, email)),
    collect(auditHits(db, email)),
    hasViewers
      ? db.all<{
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
             FROM share_questions WHERE viewer_id IN ${viewersIn} ORDER BY created_at, id`)
      : Promise.resolve([]),
    hasViewers
      ? db.all<{ viewerId: string; analytics: number; policyVersion: string; decidedAt: number }>(
          sql`SELECT viewer_id AS viewerId, analytics, policy_version AS policyVersion, decided_at AS decidedAt
            FROM viewer_consents WHERE viewer_id IN ${viewersIn} ORDER BY decided_at, id`,
        )
      : Promise.resolve([]),
    hasViewers
      ? db.all<{
          id: string;
          shareId: string;
          viewerId: string;
          assumptionId: string;
          value: number;
          unit: string;
          firstStoredAt: number;
        }>(sql`SELECT id, share_id AS shareId, viewer_id AS viewerId, assumption_id AS assumptionId,
                  value, unit, first_stored_at AS firstStoredAt
           FROM assumption_entries WHERE viewer_id IN ${viewersIn}
           ORDER BY first_stored_at, id`)
      : Promise.resolve([]),
    hasViewers
      ? db.all<{
          id: string;
          shareId: string;
          viewerId: string;
          status: string;
          body: string;
          firstStoredAt: number;
          releasedAt: number | null;
        }>(sql`SELECT id, share_id AS shareId, viewer_id AS viewerId, status, body,
                  first_stored_at AS firstStoredAt, released_at AS releasedAt
           FROM champion_briefs WHERE viewer_id IN ${viewersIn}
           ORDER BY first_stored_at, id`)
      : Promise.resolve([]),
    hasViewers
      ? db.all<{ shareId: string; viewerId: string; firstStoredAt: number }>(
          sql`SELECT share_id AS shareId, viewer_id AS viewerId, first_stored_at AS firstStoredAt
          FROM calculator_opens WHERE viewer_id IN ${viewersIn}
          ORDER BY first_stored_at, share_id, viewer_id`,
        )
      : Promise.resolve([]),
    shareTexts(db, email),
    chunkTexts(db, email, tenantId),
    sourceFields(db, email, tenantId),
    ownedUploads(db, email, tenantId),
    filenameHits(db, email),
    sourceFileNameHits(db, email),
    videoTitleHits(db, email),
    customerNameHits(db, email),
    versionSourceNameHits(db, email),
  ]);
  return {
    viewers: viewers.map((row) => ({ ...row, shareTitle: rowLabel(row.shareTitle, email) })),
    viewEvents,
    viewStats: viewStats.map((s) => ({ ...s, completed: s.completed === 1 })),
    shareRecipients: shareRecipients.map((row) => ({
      ...row,
      shareTitle: rowLabel(row.shareTitle, email),
    })),
    otpChallenges,
    rateLimitKeys: rateLimitKeys[0]?.n ?? 0,
    notifications: notifications.map(({ id, kind }) => ({ id, kind })),
    auditMentions: auditMentions.map(({ id, action }) => ({ id, action })),
    questions,
    consents: consents.map((c) => ({ ...c, analytics: c.analytics === 1 })),
    assumptionEntries,
    championBriefs,
    calculatorOpens,
    shareTexts: shareTextRows.map(({ id, title, message }) => ({
      id,
      title: excerpt(title, email),
      message: excerpt(message, email),
    })),
    knowledgeChunks: chunkRows.map(({ id, itemId, heading, text }) => ({
      id,
      itemId,
      heading: excerpt(heading, email),
      text: excerpt(text, email),
    })),
    sourceFields: sourceRows.map(({ id, author, client, title }) => ({
      id,
      author: excerpt(author, email),
      client: excerpt(client, email),
      title: excerpt(title, email),
    })),
    knowledgeObjects: knowledgeObjects(ownedRows, tenantId),
    uploadFilenames: filenames.map(({ id, excerpt: text }) => ({ id, filename: text })),
    sourceFileNames: sourceFileNames.map(({ id, excerpt: text }) => ({ id, name: text })),
    videoTitles: videoTitles.map(({ id, excerpt: text }) => ({ id, title: text })),
    customerNames: customerNames.map(({ id, excerpt: text }) => ({ id, name: text })),
    versionSourceNames: versionSourceNames.map(({ id, excerpt: text }) => ({
      id,
      sourceName: text,
    })),
  };
}

/** The object store and the vector index an erase may clear. Both are optional until a job needs them. */
export type PrivacyEraseContext = {
  tenantId: string;
  actorId: string;
  pepper: string;
  objects?: PrivacyObjectStore;
  search?: { deleteByIds(ids: string[]): Promise<void> };
};

type EraseJob = {
  rowid: number;
  tenantId: string;
  emailSha256: string;
  status: 'open' | 'complete';
  r2Keys: string[];
  vectorIds: string[];
  viewers: number;
  attempts: number;
};

function storedKeys(value: unknown): string[] {
  if (Array.isArray(value)) return value.filter((key): key is string => typeof key === 'string');
  if (typeof value !== 'string') return [];
  try {
    return storedKeys(JSON.parse(value));
  } catch {
    return [];
  }
}

/** Every job in one tenant. The key is compared in JS, never by SQL equality. */
async function jobsInTenant(db: Db, tenantId: string): Promise<EraseJob[]> {
  const rows = await db.all<{
    rowid: number;
    tenantId: string;
    emailSha256: string;
    status: 'open' | 'complete';
    r2Keys: string;
    vectorIds: string;
    viewers: number;
    attempts: number;
  }>(sql`
    SELECT rowid,
           tenant_id AS tenantId,
           email_sha256 AS emailSha256,
           status,
           r2_keys AS r2Keys,
           vector_ids AS vectorIds,
           viewers,
           attempts
    FROM privacy_erase_jobs
    WHERE tenant_id = ${tenantId}
  `);
  return rows.map((row) => ({
    ...row,
    r2Keys: storedKeys(row.r2Keys),
    vectorIds: storedKeys(row.vectorIds),
  }));
}

async function loadJob(db: Db, tenantId: string, hash: string): Promise<EraseJob | null> {
  const rows = await jobsInTenant(db, tenantId);
  let found: EraseJob | null = null;
  for (const row of rows) {
    if (constantTimeEqual(row.emailSha256, hash)) found = row;
  }
  return found;
}

/** Keys of uploaded objects tied to the address. Captured before redaction, including owner and uploader. */
async function captureObjectKeys(db: Db, email: string, tenantId: string): Promise<string[]> {
  const owned = await ownedUploads(db, email, tenantId);
  return knowledgeObjects(owned, tenantId)
    .flatMap((item) => item.keys)
    .sort();
}

/** Search-chunk ids whose text quotes the address. Vectorize uses these ids. Captured before redaction. */
async function captureVectorIds(db: Db, email: string): Promise<string[]> {
  const rows = await collectPages((after) =>
    db.all<{ id: string; text: string }>(sql`
      SELECT id, text FROM search_chunks
      WHERE id > ${after}
      ORDER BY id LIMIT ${PAGE}
    `),
  );
  return rows
    .filter((row) => identitySpans(row.text, email) !== null)
    .map((row) => row.id)
    .sort();
}

/**
 * The open job for this address, created on the first run with the keys and viewer count taken before any
 * redaction. A job that is already complete is returned as-is and its attempt counter is not bumped.
 */
async function resumeJob(
  db: Db,
  email: string,
  audit: AuditEntry,
  context: PrivacyEraseContext,
): Promise<EraseJob> {
  const hash = await eraseJobKey(context.pepper, email, context.tenantId);
  const existing = await loadJob(db, context.tenantId, hash);
  if (existing?.status === 'complete') return existing;
  if (!existing) {
    const counted = await matchingViewerIds(db, email);
    await db
      .insert(privacyEraseJobs)
      .values({
        tenantId: context.tenantId,
        actorId: context.actorId,
        emailSha256: hash,
        status: 'open',
        r2Keys: await captureObjectKeys(db, email, context.tenantId),
        vectorIds: await captureVectorIds(db, email),
        viewers: counted.length,
        attempts: 0,
        startedAt: audit.at,
      })
      .onConflictDoNothing();
  }
  const open = await loadJob(db, context.tenantId, hash);
  if (!open) throw new Error('privacy erase job missing');
  if (open.status === 'complete') return open;
  await db
    .update(privacyEraseJobs)
    .set({ attempts: sql`${privacyEraseJobs.attempts} + 1` })
    .where(and(sql`rowid = ${open.rowid}`, eq(privacyEraseJobs.status, 'open')));
  const job = await loadJob(db, context.tenantId, hash);
  if (!job) throw new Error('privacy erase job missing');
  return job;
}

/** One completion audit, in the same batch as marking the job complete. The id does not change between runs. */
function completionWrite(db: Db, id: string, entry: AuditEntry, rowid: number) {
  return db
    .insert(auditLog)
    .select(
      sql`SELECT ${id}, ${entry.actorType}, ${entry.actorId ?? null}, ${entry.action},
          ${entry.targetType ?? null}, ${entry.targetId ?? null},
          ${entry.metadata ? JSON.stringify(entry.metadata) : null}, ${entry.ipPrefix ?? null}, ${entry.at}
          WHERE EXISTS (
            SELECT 1 FROM privacy_erase_jobs WHERE rowid = ${rowid} AND status = 'open'
          )`,
    )
    .onConflictDoNothing();
}

/**
 * Every D1 change for one erase, with the viewer anonymisation first. Nothing here is committed.
 * Child deletes use ids captured before the update, because the update replaces the address.
 */
async function eraseStatements(
  db: Db,
  email: string,
  vectorIds: string[],
  tenantId: string,
): Promise<Statement[]> {
  const viewerIdList = await matchingViewerIds(db, email);
  const statements: Statement[] = [];
  for (const slice of slices(viewerIdList)) {
    statements.push(
      db
        .update(viewers)
        .set({
          email: sql`CASE WHEN EXISTS (SELECT 1 FROM viewers o WHERE o.share_id = ${viewers.shareId} AND o.email = ${ERASED})
                          THEN ${ERASED} || ':' || ${viewers.id} ELSE ${ERASED} END`,
          domain: ERASED,
        })
        .where(inArray(viewers.id, slice)),
    );
  }
  // The clock statement repeats the id list four times, so the slice stays under 100 parameters.
  for (const slice of slices(viewerIdList, 20)) {
    const ids = inList(slice);
    statements.push(
      db.delete(buyerContentClock).where(sql`
        (kind = 'question' AND key IN (SELECT viewer_id || ':' || id FROM share_questions WHERE viewer_id IN (${ids})))
        OR (kind = 'entry' AND key IN (SELECT share_id || ':' || viewer_id || ':' || assumption_id FROM assumption_entries WHERE viewer_id IN (${ids})))
        OR (kind = 'open' AND key IN (SELECT share_id || ':' || viewer_id FROM calculator_opens WHERE viewer_id IN (${ids})))
        OR (kind = 'brief' AND key IN (SELECT share_id || ':' || viewer_id FROM champion_briefs WHERE viewer_id IN (${ids})))
      `),
    );
    statements.push(
      db.delete(assumptionEntries).where(inArray(assumptionEntries.viewerId, slice)),
      db.delete(calculatorOpens).where(inArray(calculatorOpens.viewerId, slice)),
      db.delete(championBriefs).where(inArray(championBriefs.viewerId, slice)),
      db.delete(viewEvents).where(inArray(viewEvents.viewerId, slice)),
      db.delete(viewerSessions).where(inArray(viewerSessions.viewerId, slice)),
      db.delete(shareQuestions).where(inArray(shareQuestions.viewerId, slice)),
      db.delete(viewerConsents).where(inArray(viewerConsents.viewerId, slice)),
    );
  }
  const recipientRows = await db.all<{ shareId: string; email: string }>(
    sql`SELECT share_id AS shareId, email FROM share_recipients`,
  );
  for (const row of recipientRows) {
    if (!sameIdentity(row.email, email)) continue;
    statements.push(
      db
        .delete(shareRecipients)
        .where(and(eq(shareRecipients.shareId, row.shareId), eq(shareRecipients.email, row.email))),
    );
  }
  const otpRows = await db.all<{ id: string; email: string }>(
    sql`SELECT id, email FROM otp_challenges`,
  );
  statements.push(
    ...deleteStatements(
      db,
      otpChallenges,
      otpChallenges.id,
      otpRows.filter((row) => sameIdentity(row.email, email)).map((row) => row.id),
    ),
  );
  const rateRows = await collectPages((after) =>
    db.all<{ id: string }>(
      sql`SELECT key AS id FROM rate_limits WHERE key > ${after} ORDER BY key LIMIT ${PAGE}`,
    ),
  );
  for (const slice of slices(
    rateRows.filter((row) => rateKeyMatchesIdentity(row.id, email)).map((row) => row.id),
  )) {
    statements.push(db.delete(rateLimits).where(inArray(rateLimits.key, slice)));
  }
  const auditRows = await collect(auditHits(db, email));
  statements.push(
    ...auditRows.flatMap(({ id, json }) => {
      const metadata = redactStored(json, email);
      return metadata === null
        ? []
        : [
            db
              .update(auditLog)
              .set({ metadata: sql`${metadata}` })
              .where(eq(auditLog.id, id)),
          ];
    }),
  );
  const noteRows = await collect(notificationHits(db, email));
  statements.push(
    ...deleteStatements(
      db,
      notifications,
      notifications.id,
      noteRows.map((row) => row.id),
    ),
  );
  const outbox = await db.select().from(devOutbox);
  statements.push(
    ...deleteStatements(
      db,
      devOutbox,
      devOutbox.id,
      outbox
        .filter(
          (m) =>
            sameIdentity(m.toEmail, email) ||
            [m.subject, m.text, m.html].some((t) => identitySpans(t, email) !== null),
        )
        .map((m) => m.id),
    ),
  );
  statements.push(
    ...(await shareTexts(db, email)).flatMap((row) => {
      const title = replaced(row.title, email);
      const message = replaced(row.message, email);
      if (title === undefined && message === undefined) return [];
      return [
        db
          .update(shares)
          .set({
            ...(title !== undefined ? { title } : {}),
            ...(message !== undefined ? { message } : {}),
          })
          .where(eq(shares.id, row.id)),
      ];
    }),
    ...(await chunkTexts(db, email, tenantId)).flatMap((row) => {
      const heading = replaced(row.heading, email);
      const text = replaced(row.text, email);
      if (heading === undefined && text === undefined) return [];
      return [
        db
          .update(knowledgeChunks)
          .set({
            ...(heading !== undefined ? { heading } : {}),
            ...(text !== undefined ? { text } : {}),
          })
          .where(eq(knowledgeChunks.id, row.id)),
      ];
    }),
    ...(await sourceFields(db, email, tenantId)).flatMap((row) => {
      const author = replaced(row.author, email);
      const client = replaced(row.client, email);
      const title = replaced(row.title, email);
      if (author === undefined && client === undefined && title === undefined) return [];
      return [
        db
          .update(sourceItems)
          .set({
            ...(author !== undefined ? { author } : {}),
            ...(client !== undefined ? { client } : {}),
            ...(title !== undefined ? { title } : {}),
          })
          .where(eq(sourceItems.id, row.id)),
      ];
    }),
  );
  const [filenames, sourceNames, titles, customerNames, versionNames] = await Promise.all([
    filenameHits(db, email),
    sourceFileNameHits(db, email),
    videoTitleHits(db, email),
    customerNameHits(db, email),
    versionSourceNameHits(db, email),
  ]);
  statements.push(
    ...redactionStatements(filenames, (id, value) =>
      db.update(uploads).set({ filename: value }).where(eq(uploads.id, id)),
    ),
    ...redactionStatements(sourceNames, (id, value) =>
      db.update(sourceFiles).set({ name: value }).where(eq(sourceFiles.id, id)),
    ),
    ...redactionStatements(titles, (id, value) =>
      db.update(videos).set({ title: value }).where(eq(videos.id, id)),
    ),
    ...redactionStatements(customerNames, (id, value) =>
      db.update(customers).set({ name: value }).where(eq(customers.id, id)),
    ),
    ...redactionStatements(versionNames, (id, value) =>
      db.update(videoVersions).set({ sourceName: value }).where(eq(videoVersions.id, id)),
    ),
  );
  const analyses = await collectPages((after) =>
    db.all<{
      id: string;
      ocr: string | null;
      summary: string | null;
      chapters: string | null;
      suggestions: string | null;
    }>(sql`
      SELECT version_id AS id, ocr, summary, chapters, suggestions
      FROM video_analysis
      WHERE version_id > ${after}
      ORDER BY version_id LIMIT ${PAGE}
    `),
  );
  for (const row of analyses) {
    const ocr = replaced(row.ocr, email);
    const summary = replaced(row.summary, email);
    const chapters = replaced(row.chapters, email);
    const suggestions = replaced(row.suggestions, email);
    if (
      ocr === undefined &&
      summary === undefined &&
      chapters === undefined &&
      suggestions === undefined
    ) {
      continue;
    }
    statements.push(
      db
        .update(videoAnalysis)
        .set({
          ...(ocr !== undefined ? { ocr: sql`${ocr}` } : {}),
          ...(summary !== undefined ? { summary } : {}),
          ...(chapters !== undefined ? { chapters: sql`${chapters}` } : {}),
          ...(suggestions !== undefined ? { suggestions: sql`${suggestions}` } : {}),
        })
        .where(eq(videoAnalysis.versionId, row.id)),
    );
  }
  const detectionRows = await collectPages((after) =>
    db.all<{ id: string; text: string; normalized: string }>(sql`
      SELECT id, text, normalized FROM detections
      WHERE id > ${after}
      ORDER BY id LIMIT ${PAGE}
    `),
  );
  for (const row of detectionRows) {
    const text = replaced(row.text, email);
    const normalized = replaced(row.normalized, email);
    if (text === undefined && normalized === undefined) continue;
    statements.push(
      db
        .update(detections)
        .set({
          ...(text !== undefined ? { text } : {}),
          ...(normalized !== undefined ? { normalized } : {}),
        })
        .where(eq(detections.id, row.id)),
    );
  }
  for (const slice of slices(vectorIds)) {
    const rows = await db.all<{ id: string; text: string }>(
      sql`SELECT id, text FROM search_chunks WHERE id IN (${inList(slice)})`,
    );
    for (const row of rows) {
      const text = replaced(row.text, email);
      if (text === undefined) continue;
      statements.push(db.update(searchChunks).set({ text }).where(eq(searchChunks.id, row.id)));
    }
  }
  return statements;
}

/**
 * Erases everything held about `email`. Returns how many viewer rows that job was counted for, or 0 when
 * the job was already complete.
 *
 * One `privacy_erase_jobs` row is written before any other change. Its key is HMAC-SHA256 of
 * `privacy.erase:` plus the tenant plus the address. The address is lowercased and normalised before the
 * HMAC. The HMAC key is an HKDF-SHA-256 subkey of `pepper` (the existing `OTP_PEPPER`), info
 * `vision.privacy.erase.v1`, salt `vision.privacy.erase.salt.v1`. It is not a plain SHA-256 of the address
 * and not an HMAC under the raw pepper. The row stores the tenant, the actor, the R2 keys found at that
 * moment and the viewer count. Lookup compares the key with `constantTimeEqual` inside the tenant.
 * Later steps are safe to run again: a retry reads that row instead of scanning text that may already
 * have been redacted.
 *
 * A finished row is kept for {@link PRIVACY_ERASE_JOB_KEEP_MS} (24 hours) so a repeat still finds it.
 * A row whose completed time is exactly that old is deleted. Older finished rows are deleted at the start
 * of an erase, and by the daily scheduled job. An open erase job is kept for 7 days
 * ({@link PRIVACY_ERASE_OPEN_JOB_MAX_MS}). After that the row is deleted, and so is a finished row whose
 * completed time is missing. The stored R2 keys go with it. The completion audit is a separate row and is
 * not deleted here. A delete that fails for one tenant does not stop the purge of the others.
 *
 * When `objects` is passed, those stored keys are deleted before any redaction. Deleting a missing key
 * does nothing, so a retry after a partial delete finishes the same list. A throw from `delete` leaves
 * the job open and leaves the rows unredacted. Only the stored keys are deleted. Video files and source
 * media are not in that list. Only an uploaded item the subject owns in the requested tenant is deleted.
 * A file someone else owns is kept, including one the subject uploaded. The quote is redacted.
 * A job that has keys and no `objects` throws before redaction, so those keys are not thrown away.
 *
 * `attempts` on the job goes up by one on every run of an open job, including a run that throws. That
 * counter is not an audit row. The `privacy.erase` audit row is written once, after the data batch and
 * the vector deletes, in the same batch that marks the job complete, with an id fixed from the job key.
 * A thrown run leaves the job open and does not write that audit. A call that finds the job already
 * complete returns without a second audit.
 *
 * Every D1 change is one batch. The viewer address is anonymised first in that batch. A failure rolls
 * the notification deletes, the outbox deletes, the audit rewrites and the other redactions back with
 * it. Vectorize deletes run only after that batch commits. A vector delete that fails is reported and
 * leaves the job open, so the next erase retries the stored ids. Search-chunk ids are those vector ids.
 *
 * `email` is trimmed, put in Unicode NFC, and full-case-folded before any match. The comparison is done
 * in JavaScript. Free text is matched only as a whole address. Viewer, invitation, sign-in code and outbox
 * rows are matched on that folded identity.
 *
 * Viewer rows stay (same ids) with the address and domain replaced, so `view_stats` and every share total are
 * unchanged. Video transcripts (`video_analysis.transcript`) are left as they are: they belong to the video,
 * not the viewer. Their `view_events` are deleted: the timeline of who watched what and when is personal data,
 * the totals are not. Their questions (with the answers given), assumption entries, calculator opens, champion
 * briefs and consent receipts are deleted too. Notifications that quote the address are deleted; audit metadata
 * that quotes it is rewritten in place. A screening title or message, knowledge chunk text and heading, a source
 * item's author, client and title, an upload filename, a source-file name, a video title, a customer name and a
 * version source name are rewritten the same way when they quote the address.
 */
export async function erase(
  db: Db,
  email: string,
  audit: AuditEntry,
  context: PrivacyEraseContext,
): Promise<number> {
  email = foldIdentity(email);
  if (!context.pepper) throw new Error('privacy erase needs a pepper');
  await purgeFinishedEraseJobs(db, audit.at);
  const job = await resumeJob(db, email, audit, context);
  const objects = context.objects;
  if (job.status === 'complete') return 0;
  if (job.r2Keys.length > 0 && !objects) {
    throw new Error('privacy erase has objects to delete and no bucket');
  }
  if (objects) {
    for (const key of job.r2Keys) await objects.delete(key);
  }
  const statements = await eraseStatements(db, email, job.vectorIds, context.tenantId);
  const [first, ...rest] = statements;
  if (first) await db.batch([first, ...rest]);
  if (job.vectorIds.length > 0) {
    if (!context.search) throw new Error('privacy erase has vectors to delete and no index');
    try {
      await context.search.deleteByIds(job.vectorIds);
    } catch (err) {
      const message = err instanceof Error ? err.message : 'vector delete failed';
      throw new Error(`privacy erase vector delete failed: ${message}`, { cause: err });
    }
  }
  // The uploader's id, or a key whose filename is the safe form of this address.
  // Abort of the multipart happens in the portal before this delete. A failed abort is not
  // written back: that would keep the subject's filename.
  const subjectAborts = await listForSubject(db, email);
  await forgetIds(
    db,
    subjectAborts.map((row) => row.id),
  );
  await db.batch([
    completionWrite(db, await stableId(`privacy.erase:${job.emailSha256}`), audit, job.rowid),
    db
      .update(privacyEraseJobs)
      .set({ status: 'complete', completedAt: audit.at })
      .where(and(sql`rowid = ${job.rowid}`, eq(privacyEraseJobs.status, 'open'))),
  ]);
  const finished = await loadJob(db, job.tenantId, job.emailSha256);
  if (finished?.status !== 'complete') throw new Error('privacy erase did not complete');
  return job.viewers;
}
