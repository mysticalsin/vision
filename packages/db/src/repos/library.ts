import { and, asc, eq, inArray, isNotNull, sql } from 'drizzle-orm';
import type { Db } from '../client.js';
import {
  customers,
  searchChunks,
  taxonomyTerms,
  users,
  videoAnalysis,
  videoCustomers,
  videos,
  videoUseCases,
  videoVersions,
} from '../schema.js';
import type { VideoSection } from '../types.js';
import type { Video } from './videos.js';

/** D1 allows 100 bound parameters per statement: lookups by id list go in slices well below that. */
const IN_SLICE = 50;

async function inSlices<T, R>(ids: readonly T[], run: (part: T[]) => Promise<R[]>): Promise<R[]> {
  const out: R[] = [];
  for (let i = 0; i < ids.length; i += IN_SLICE)
    out.push(...(await run(ids.slice(i, i + IN_SLICE))));
  return out;
}

const present = <T>(values: readonly (T | null | undefined)[]): T[] => [
  ...new Set(values.filter((v): v is T => v !== null && v !== undefined)),
];

// ---------------------------------------------------------------- cards

/** What a library tile shows. Built only from published videos and their published version. */
export interface VideoCard {
  id: string;
  title: string;
  section: VideoSection | null;
  /** Worker URL of the poster, or null when the published version has none. */
  posterUrl: string | null;
  durationMs: number | null;
  serviceLine: { id: string; name: string } | null;
  offer: { id: string; name: string } | null;
  language: string | null;
  customers: { id: string; name: string }[];
  /** Names past the three shown on a card or the hero. Never a fake customer row. */
  customerOverflow: number;
  ownerName: string | null;
  publishedAt: number | null;
}

export const posterUrlOf = (videoId: string) => `/api/videos/${videoId}/poster`;

/** Cards for already-fetched published `rows` (caller guarantees the status), in the same order. */
export async function cardsFor(db: Db, rows: readonly Video[]): Promise<VideoCard[]> {
  if (rows.length === 0) return [];

  const [versionRows, termRows, ownerRows, customerRows] = await Promise.all([
    inSlices(present(rows.map((r) => r.publishedVersionId)), (part) =>
      db
        .select({
          id: videoVersions.id,
          durationMs: videoVersions.durationMs,
          posterKey: videoVersions.posterKey,
        })
        .from(videoVersions)
        .where(inArray(videoVersions.id, part)),
    ),
    inSlices(present(rows.flatMap((r) => [r.serviceLineId, r.offerId])), (part) =>
      db
        .select({ id: taxonomyTerms.id, name: taxonomyTerms.name })
        .from(taxonomyTerms)
        .where(inArray(taxonomyTerms.id, part)),
    ),
    inSlices(present(rows.map((r) => r.ownerUserId)), (part) =>
      db
        .select({ id: users.id, name: users.name, email: users.email })
        .from(users)
        .where(inArray(users.id, part)),
    ),
    inSlices(
      rows.map((r) => r.id),
      (part) =>
        db
          .select({ videoId: videoCustomers.videoId, id: customers.id, name: customers.name })
          .from(videoCustomers)
          .innerJoin(customers, eq(customers.id, videoCustomers.customerId))
          .where(inArray(videoCustomers.videoId, part))
          .orderBy(sql`${customers.name} COLLATE NOCASE`, asc(customers.id)),
    ),
  ]);

  const versionById = new Map(versionRows.map((v) => [v.id, v]));
  const termById = new Map(termRows.map((t) => [t.id, t]));
  const ownerById = new Map(ownerRows.map((u) => [u.id, u]));
  const term = (id: string | null) => {
    const t = id ? termById.get(id) : undefined;
    return t ? { id: t.id, name: t.name } : null;
  };

  return rows.map((video) => {
    const version = video.publishedVersionId
      ? versionById.get(video.publishedVersionId)
      : undefined;
    const owner = video.ownerUserId ? ownerById.get(video.ownerUserId) : undefined;
    return {
      id: video.id,
      title: video.title,
      section: video.section,
      posterUrl: version?.posterKey ? posterUrlOf(video.id) : null,
      durationMs: version?.durationMs ?? null,
      serviceLine: term(video.serviceLineId),
      offer: term(video.offerId),
      language: video.language,
      ...shownCustomers(
        customerRows.filter((c) => c.videoId === video.id).map((c) => ({ id: c.id, name: c.name })),
      ),
      ownerName: owner ? (owner.name ?? owner.email) : null,
      publishedAt: video.publishedAt,
    };
  });
}

/**
 * Names painted on a card and the hero. Three is enough to name the video; the rest collapse to
 * `+N more` so a long list cannot stretch the hero past the viewport.
 */
export const CUSTOMER_NAMES_SHOWN = 3;

function shownCustomers(rows: { id: string; name: string }[]): {
  customers: { id: string; name: string }[];
  customerOverflow: number;
} {
  if (rows.length <= CUSTOMER_NAMES_SHOWN) return { customers: rows, customerOverflow: 0 };
  return {
    customers: rows.slice(0, CUSTOMER_NAMES_SHOWN),
    customerOverflow: rows.length - CUSTOMER_NAMES_SHOWN,
  };
}

/** Default and hard maximum for one page of `customersWithCounts`. */
export const CUSTOMER_PAGE_DEFAULT = 50;
export const CUSTOMER_PAGE_MAX = 100;

export interface CustomerCount {
  id: string;
  name: string;
  videoCount: number;
}

/** The last row of the previous page. Order is the name, case-insensitive, then id. `q` is the search that minted it. */
export interface CustomerCursor {
  name: string;
  id: string;
  q: string;
}

export interface CustomerPageQuery {
  /** Clamped to {@link CUSTOMER_PAGE_MAX}. Omitted means {@link CUSTOMER_PAGE_DEFAULT}. */
  limit?: number;
  cursor?: CustomerCursor;
  /** Substring of the name. Case and accents are ignored. `%`, `_` and `\\` match themselves. */
  q?: string;
}

export interface CustomerPage {
  items: CustomerCount[];
  nextCursor: CustomerCursor | null;
  total: number;
}

const escapeLike = (value: string) => value.replace(/[\\%_]/g, (ch) => `\\${ch}`);

/** Accented letters folded before lower(), which in SQLite only changes ASCII A-Z. */
const ACCENT_FOLDS: readonly [string, string][] = [
  ['à', 'a'],
  ['á', 'a'],
  ['â', 'a'],
  ['ä', 'a'],
  ['ã', 'a'],
  ['å', 'a'],
  ['À', 'a'],
  ['Á', 'a'],
  ['Â', 'a'],
  ['Ä', 'a'],
  ['Ã', 'a'],
  ['Å', 'a'],
  ['è', 'e'],
  ['é', 'e'],
  ['ê', 'e'],
  ['ë', 'e'],
  ['È', 'e'],
  ['É', 'e'],
  ['Ê', 'e'],
  ['Ë', 'e'],
  ['ì', 'i'],
  ['í', 'i'],
  ['î', 'i'],
  ['ï', 'i'],
  ['Ì', 'i'],
  ['Í', 'i'],
  ['Î', 'i'],
  ['Ï', 'i'],
  ['ò', 'o'],
  ['ó', 'o'],
  ['ô', 'o'],
  ['ö', 'o'],
  ['õ', 'o'],
  ['Ò', 'o'],
  ['Ó', 'o'],
  ['Ô', 'o'],
  ['Ö', 'o'],
  ['Õ', 'o'],
  ['ù', 'u'],
  ['ú', 'u'],
  ['û', 'u'],
  ['ü', 'u'],
  ['Ù', 'u'],
  ['Ú', 'u'],
  ['Û', 'u'],
  ['Ü', 'u'],
  ['ç', 'c'],
  ['Ç', 'c'],
  ['ñ', 'n'],
  ['Ñ', 'n'],
  ['ý', 'y'],
  ['Ý', 'y'],
  ['ÿ', 'y'],
];

function foldSearch(value: string): string {
  let out = value;
  for (const [from, to] of ACCENT_FOLDS) out = out.replaceAll(from, to);
  return out.toLowerCase();
}

function foldedCustomerName() {
  // The letters are a fixed list, not user input, so they stay literals and the statement
  // does not spend a bound parameter on each one (D1 allows 100).
  let expr = sql`${customers.name}`;
  for (const [from, to] of ACCENT_FOLDS) {
    expr = sql`replace(${expr}, ${sql.raw(`'${from}'`)}, ${sql.raw(`'${to}'`)})`;
  }
  return sql`lower(${expr})`;
}

const pageLimit = (limit: number | undefined) =>
  Math.min(CUSTOMER_PAGE_MAX, Math.max(1, Math.floor(limit ?? CUSTOMER_PAGE_DEFAULT)));

/** Opaque page mark. Null when `raw` is not one this module encoded. */
export function encodeCustomerCursor(cursor: CustomerCursor): string {
  const bytes = new TextEncoder().encode(JSON.stringify([cursor.name, cursor.id, cursor.q]));
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/g, '');
}

const ULID = /^[0-9A-HJKMNP-TV-Z]{26}$/;

export function decodeCustomerCursor(raw: string): CustomerCursor | null {
  if (raw.length < 4 || raw.length > 512) return null;
  try {
    const base64 = raw.replaceAll('-', '+').replaceAll('_', '/');
    const padded = base64 + '='.repeat((4 - (base64.length % 4)) % 4);
    const binary = atob(padded);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    const parsed = JSON.parse(new TextDecoder().decode(bytes)) as unknown;
    if (!Array.isArray(parsed) || (parsed.length !== 2 && parsed.length !== 3)) return null;
    const [name, id, query] = parsed;
    if (typeof name !== 'string' || typeof id !== 'string') return null;
    if (parsed.length === 3 && typeof query !== 'string') return null;
    if (name.length < 1 || name.length > 240 || !ULID.test(id)) return null;
    const q = typeof query === 'string' ? query : '';
    if (q.length > 120) return null;
    return { name, id, q };
  } catch {
    return null;
  }
}

/**
 * Customers with at least one published video, A to Z (case-insensitive, id breaks a tie), with how many.
 * One page. `total` counts every match, including rows this page does not return.
 */
export async function customersWithCounts(
  db: Db,
  options: CustomerPageQuery = {},
): Promise<CustomerPage> {
  const limit = pageLimit(options.limit);
  const needle = options.q?.trim();
  const search = needle
    ? sql`${foldedCustomerName()} LIKE ${`%${escapeLike(foldSearch(needle))}%`} ESCAPE '\\'`
    : undefined;
  const cursor = options.cursor;
  const after = cursor
    ? sql`(${customers.name} COLLATE NOCASE > ${cursor.name} COLLATE NOCASE OR (${customers.name} COLLATE NOCASE = ${cursor.name} COLLATE NOCASE AND ${customers.id} > ${cursor.id}))`
    : undefined;
  const published = and(eq(videos.id, videoCustomers.videoId), eq(videos.status, 'published'));
  const linked = eq(videoCustomers.customerId, customers.id);

  const [rows, counted] = await Promise.all([
    db
      .select({
        id: customers.id,
        name: customers.name,
        videoCount: sql<number>`count(*)`,
      })
      .from(customers)
      .innerJoin(videoCustomers, linked)
      .innerJoin(videos, published)
      .where(and(sql`1 = 1`, search, after))
      .groupBy(customers.id)
      .orderBy(sql`${customers.name} COLLATE NOCASE`, asc(customers.id))
      .limit(limit + 1),
    db
      .select({ total: sql<number>`count(distinct ${customers.id})` })
      .from(customers)
      .innerJoin(videoCustomers, linked)
      .innerJoin(videos, published)
      .where(search ?? sql`1 = 1`),
  ]);

  const page = rows.slice(0, limit);
  const last = page.at(-1);
  return {
    items: page.map((row) => ({
      id: row.id,
      name: row.name,
      videoCount: Number(row.videoCount),
    })),
    nextCursor:
      rows.length > limit && last ? { name: last.name, id: last.id, q: needle ?? '' } : null,
    total: Number(counted[0]?.total ?? 0),
  };
}

/**
 * What the library filters offer: active service lines, offers and use cases, the languages that published
 * videos are in, and the staff who own at least one published video (same display name as on a card).
 */
export async function filterOptions(db: Db) {
  const [terms, languageRows, ownerRows] = await Promise.all([
    db
      .select({ id: taxonomyTerms.id, kind: taxonomyTerms.kind, name: taxonomyTerms.name })
      .from(taxonomyTerms)
      .where(eq(taxonomyTerms.active, true))
      .orderBy(asc(taxonomyTerms.position), asc(taxonomyTerms.name)),
    db
      .selectDistinct({ language: videos.language })
      .from(videos)
      .where(and(eq(videos.status, 'published'), isNotNull(videos.language)))
      .orderBy(asc(videos.language)),
    db
      .selectDistinct({ id: users.id, name: users.name, email: users.email })
      .from(users)
      .innerJoin(videos, and(eq(videos.ownerUserId, users.id), eq(videos.status, 'published'))),
  ]);
  const ofKind = (kind: (typeof terms)[number]['kind']) =>
    terms.filter((t) => t.kind === kind).map((t) => ({ id: t.id, name: t.name }));
  return {
    serviceLines: ofKind('service_line'),
    offers: ofKind('offer'),
    useCases: ofKind('use_case'),
    languages: present(languageRows.map((r) => r.language)),
    owners: ownerRows
      .map((u) => ({ id: u.id, name: u.name ?? u.email }))
      .sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id)),
  };
}

// ---------------------------------------------------------------- one published video

/**
 * The video and its published version, only while the video is `published` and has one: processing,
 * needs_review, archived and deleted videos, and unknown ids, all give null (callers answer 404).
 */
export async function findPublished(db: Db, videoId: string) {
  const [row] = await db
    .select({ video: videos, version: videoVersions })
    .from(videos)
    .innerJoin(
      videoVersions,
      and(eq(videoVersions.id, videos.publishedVersionId), eq(videoVersions.videoId, videos.id)),
    )
    .where(and(eq(videos.id, videoId), eq(videos.status, 'published')))
    .limit(1);
  return row ?? null;
}

/** Published videos and their published versions for `videoIds`, keyed by video id. */
export async function findPublishedMany(db: Db, videoIds: readonly string[]) {
  const unique = [...new Set(videoIds)];
  const rows = await inSlices(unique, (part) =>
    db
      .select({ video: videos, version: videoVersions })
      .from(videos)
      .innerJoin(
        videoVersions,
        and(eq(videoVersions.id, videos.publishedVersionId), eq(videoVersions.videoId, videos.id)),
      )
      .where(and(inArray(videos.id, part), eq(videos.status, 'published'))),
  );
  return new Map(rows.map((row) => [row.video.id, row]));
}

/** The published version's analysis (summary, chapters, transcript) and the video's use cases. */
export async function publishedDetail(db: Db, video: Video) {
  const versionId = video.publishedVersionId;
  const [analysis, useCases] = await Promise.all([
    versionId
      ? db
          .select({
            summary: videoAnalysis.summary,
            chapters: videoAnalysis.chapters,
            transcript: videoAnalysis.transcript,
          })
          .from(videoAnalysis)
          .where(eq(videoAnalysis.versionId, versionId))
          .limit(1)
          .then((r) => r[0] ?? null)
      : null,
    db
      .select({ id: taxonomyTerms.id, name: taxonomyTerms.name })
      .from(videoUseCases)
      .innerJoin(taxonomyTerms, eq(taxonomyTerms.id, videoUseCases.termId))
      .where(eq(videoUseCases.videoId, video.id))
      .orderBy(asc(taxonomyTerms.position), asc(taxonomyTerms.name)),
  ]);
  return { analysis, useCases };
}

export interface PublishedVideoSummary {
  summary: string | null;
  chapters: NonNullable<typeof videoAnalysis.$inferSelect.chapters>;
  useCases: { id: string; name: string }[];
}

/**
 * Batched summary, chapters and use cases for published `rows` (omitting full transcripts).
 * Two batched queries total regardless of how many videos are requested.
 */
export async function publishedSummariesFor(
  db: Db,
  rows: readonly Video[],
): Promise<Map<string, PublishedVideoSummary>> {
  const result = new Map<string, PublishedVideoSummary>();
  if (rows.length === 0) return result;

  const versionIds = present(rows.map((row) => row.publishedVersionId));
  const videoIds = [...new Set(rows.map((row) => row.id))];

  const [analysisRows, useCaseRows] = await Promise.all([
    inSlices(versionIds, (part) =>
      db
        .select({
          versionId: videoAnalysis.versionId,
          summary: videoAnalysis.summary,
          chapters: videoAnalysis.chapters,
        })
        .from(videoAnalysis)
        .where(inArray(videoAnalysis.versionId, part)),
    ),
    inSlices(videoIds, (part) =>
      db
        .select({
          videoId: videoUseCases.videoId,
          id: taxonomyTerms.id,
          name: taxonomyTerms.name,
        })
        .from(videoUseCases)
        .innerJoin(taxonomyTerms, eq(taxonomyTerms.id, videoUseCases.termId))
        .where(inArray(videoUseCases.videoId, part))
        .orderBy(asc(taxonomyTerms.position), asc(taxonomyTerms.name)),
    ),
  ]);

  const analysisByVersion = new Map(analysisRows.map((row) => [row.versionId, row]));
  const useCasesByVideo = new Map<string, { id: string; name: string }[]>();
  for (const row of useCaseRows) {
    const list = useCasesByVideo.get(row.videoId);
    const entry = { id: row.id, name: row.name };
    if (list) list.push(entry);
    else useCasesByVideo.set(row.videoId, [entry]);
  }

  for (const video of rows) {
    const analysis = video.publishedVersionId
      ? analysisByVersion.get(video.publishedVersionId)
      : undefined;
    result.set(video.id, {
      summary: analysis?.summary ?? null,
      chapters: analysis?.chapters ?? [],
      useCases: useCasesByVideo.get(video.id) ?? [],
    });
  }
  return result;
}

/** Published videos among `ids` (any order). */
export async function publishedByIds(db: Db, ids: readonly string[]): Promise<Video[]> {
  return inSlices(ids, (part) =>
    db
      .select()
      .from(videos)
      .where(and(inArray(videos.id, part), eq(videos.status, 'published'))),
  );
}

// ---------------------------------------------------------------- search

/** A search chunk that is currently visible: its version is the published version of a published video. */
export interface LiveChunk {
  id: string;
  videoId: string;
  kind: string;
  startMs: number | null;
  text: string;
}

/**
 * Full-text hits for an FTS5 MATCH expression (build it with `ftsMatchQuery`; never pass user text),
 * best bm25 first. Restricted to visible chunks inside the query, so stale versions cannot crowd out the `limit`.
 */
export async function ftsChunkIds(db: Db, match: string, limit: number): Promise<string[]> {
  const rows = await db.all<{ id: string }>(sql`
    SELECT c.id AS id
    FROM search_fts
    JOIN search_chunks c ON c.rowid = search_fts.rowid
    JOIN videos v ON v.id = c.video_id
    WHERE search_fts MATCH ${match}
      AND v.status = 'published'
      AND c.version_id = v.published_version_id
    ORDER BY bm25(search_fts), c.id
    LIMIT ${limit}`);
  return rows.map((r) => r.id);
}

/**
 * The visible chunks among `ids`: drops vectors that outlived their chunk, chunks of unpublished, archived and
 * deleted videos, and of any version other than the published one (e.g. a replacement still in review).
 */
export async function liveChunks(db: Db, ids: readonly string[]): Promise<LiveChunk[]> {
  return inSlices(ids, (part) =>
    db
      .select({
        id: searchChunks.id,
        videoId: searchChunks.videoId,
        kind: searchChunks.kind,
        startMs: searchChunks.startMs,
        text: searchChunks.text,
      })
      .from(searchChunks)
      .innerJoin(videos, eq(videos.id, searchChunks.videoId))
      .where(
        and(
          inArray(searchChunks.id, part),
          eq(videos.status, 'published'),
          eq(searchChunks.versionId, videos.publishedVersionId),
        ),
      ),
  );
}
