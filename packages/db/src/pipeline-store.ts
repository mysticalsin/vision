import {
  newId,
  type AnalysisRecord,
  type NewChunk,
  type NewDetection,
  type PipelineMedia,
  type PipelineStore,
} from '@vision/core';
import { and, asc, eq, inArray, isNull, or, sql, type SQL } from 'drizzle-orm';
import type { Db } from './client.js';
import { decideVersion } from './version-transition.js';
import { insertOnce } from './repos/notifications.js';
import {
  customers,
  detections,
  ignoredOrgs,
  searchChunks,
  taxonomyTerms,
  users,
  videoAnalysis,
  videos,
  videoVersions,
} from './schema.js';

/** D1 allows 100 bound parameters per statement; rows per INSERT are kept well below that. */
const DETECTION_ROWS_PER_INSERT = 5;
const CHUNK_ROWS_PER_INSERT = 10;

function slices<T>(items: readonly T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

/** Video statuses that move to `needs_review` when a new version is ready (published, archived, deleted do not). */
const REVIEWABLE_VIDEO_STATUSES = ['processing', 'needs_review'] as const;

/**
 * The run a ready or failure write is allowed to touch.
 * A caller that names its run matches that workflow id. It may also match a row that had no id at
 * read time and still has none (the id is stored just after the workflow starts). A caller that
 * does not name a run matches only the id this read observed, so a reprocess that lands before the
 * write does not match.
 */
function sameRun(runId: string | undefined, observed: string | null): SQL {
  if (runId === undefined) {
    return observed === null
      ? isNull(videoVersions.workflowId)
      : eq(videoVersions.workflowId, observed);
  }
  if (observed === null) {
    return (
      or(eq(videoVersions.workflowId, runId), isNull(videoVersions.workflowId)) ??
      eq(videoVersions.workflowId, runId)
    );
  }
  return eq(videoVersions.workflowId, runId);
}

/** The `PipelineStore` port over D1. D1 has no transactions: multi-row replacements go through `db.batch`. */
export function createPipelineStore(db: Db): PipelineStore {
  /** One `kind` notification per active admin, none for an admin who already has it for this version. */
  async function notifyAdmins(
    kind: string,
    version: { id: string; videoId: string },
    at: number,
    extra: Record<string, string> = {},
    guard?: SQL,
  ) {
    const admins = await db
      .select({ id: users.id })
      .from(users)
      .where(and(eq(users.role, 'admin'), sql`${users.disabledAt} IS NULL`));
    return insertOnce(
      db,
      admins.map((a) => ({
        userId: a.id,
        kind,
        payload: { videoId: version.videoId, versionId: version.id, ...extra },
        at,
      })),
      guard,
    );
  }

  return {
    async getVersion(versionId) {
      const [row] = await db
        .select({
          id: videoVersions.id,
          videoId: videoVersions.videoId,
          sourceKey: videoVersions.sourceKey,
          videoStatus: videos.status,
          status: videoVersions.status,
        })
        .from(videoVersions)
        .innerJoin(videos, eq(videos.id, videoVersions.videoId))
        .where(eq(videoVersions.id, versionId))
        .limit(1);
      return row ?? null;
    },

    async markProcessing(versionId) {
      const [row] = await db
        .select({ status: videoVersions.status })
        .from(videoVersions)
        .where(eq(videoVersions.id, versionId))
        .limit(1);
      if (!row) return;
      const decision = decideVersion(row.status, 'startProcessing', versionId);
      if (!decision.ok) return;
      await db
        .update(videoVersions)
        .set({ status: decision.status, error: null })
        .where(and(eq(videoVersions.id, versionId), eq(videoVersions.status, row.status)));
    },

    async saveMedia(versionId, media: PipelineMedia) {
      await db
        .update(videoVersions)
        .set({
          durationMs: media.durationMs,
          width: media.width,
          height: media.height,
          hlsPrefix: media.hlsPrefix,
          posterKey: media.posterKey,
        })
        .where(eq(videoVersions.id, versionId));
    },

    async saveAnalysis(versionId, analysis: AnalysisRecord, at) {
      const values = {
        transcript: analysis.transcript,
        ocr: analysis.ocr.map((o) => ({
          atMs: o.atMs,
          text: o.text,
          frameKey: o.frameKey,
          ...(o.confidence === undefined ? {} : { confidence: o.confidence }),
        })),
        summary: analysis.summary,
        chapters: analysis.chapters,
        suggestions: analysis.suggestions,
        languageDetected: analysis.languageDetected,
      };
      await db
        .insert(videoAnalysis)
        .values({ versionId, ...values, createdAt: at })
        .onConflictDoUpdate({ target: videoAnalysis.versionId, set: { ...values, createdAt: at } });
    },

    async getAnalysis(versionId) {
      const [row] = await db
        .select({
          transcript: videoAnalysis.transcript,
          ocr: videoAnalysis.ocr,
          summary: videoAnalysis.summary,
        })
        .from(videoAnalysis)
        .where(eq(videoAnalysis.versionId, versionId))
        .limit(1);
      if (!row) return null;
      return {
        transcript: row.transcript ?? [],
        ocr: (row.ocr ?? []).map((o) => ({
          atMs: o.atMs,
          text: o.text,
          frameKey: o.frameKey ?? '',
          ...(o.confidence === undefined ? {} : { confidence: o.confidence }),
        })),
        summary: row.summary,
      };
    },

    async loadVocab() {
      const rows = await db
        .select({ kind: taxonomyTerms.kind, name: taxonomyTerms.name })
        .from(taxonomyTerms)
        .where(eq(taxonomyTerms.active, true))
        .orderBy(asc(taxonomyTerms.position), asc(taxonomyTerms.name));
      const names = (kind: 'service_line' | 'offer' | 'use_case') =>
        rows.filter((r) => r.kind === kind).map((r) => r.name);
      return {
        serviceLines: names('service_line'),
        offers: names('offer'),
        useCases: names('use_case'),
      };
    },

    async loadCustomers() {
      return db
        .select({ id: customers.id, name: customers.name, aliases: customers.aliases })
        .from(customers);
    },

    async loadIgnored() {
      const rows = await db.select({ normalized: ignoredOrgs.normalized }).from(ignoredOrgs);
      return rows.map((r) => r.normalized);
    },

    async replaceDetections(version, rows: NewDetection[]) {
      await db.batch([
        db.delete(detections).where(eq(detections.versionId, version.id)),
        ...slices(rows, DETECTION_ROWS_PER_INSERT).map((part) =>
          db.insert(detections).values(
            part.map((d) => ({
              id: newId(),
              versionId: version.id,
              videoId: version.videoId,
              text: d.text,
              normalized: d.normalized,
              matchedCustomerId: d.matchedCustomerId,
              source: d.source,
              startMs: d.startMs,
              frameKey: d.frameKey,
              confidence: d.confidence,
              status: 'pending' as const,
            })),
          ),
        ),
      ]);
    },

    async chunkIds(versionId) {
      const rows = await db
        .select({ id: searchChunks.id })
        .from(searchChunks)
        .where(eq(searchChunks.versionId, versionId));
      return rows.map((r) => r.id);
    },

    async replaceChunks(version, chunks: NewChunk[]) {
      // Delete, then insert (never INSERT OR REPLACE): the FTS triggers must see each removed row.
      await db.batch([
        db.delete(searchChunks).where(eq(searchChunks.versionId, version.id)),
        ...slices(chunks, CHUNK_ROWS_PER_INSERT).map((part) =>
          db.insert(searchChunks).values(
            part.map((c) => ({
              id: c.id,
              videoId: version.videoId,
              versionId: version.id,
              kind: c.kind,
              startMs: c.startMs,
              endMs: c.endMs,
              text: c.text,
            })),
          ),
        ),
      ]);
    },

    async markReady(versionId, at, runId?: string) {
      const [version] = await db
        .select({
          id: videoVersions.id,
          videoId: videoVersions.videoId,
          status: videoVersions.status,
          workflowId: videoVersions.workflowId,
        })
        .from(videoVersions)
        .where(eq(videoVersions.id, versionId))
        .limit(1);
      if (!version) return;
      const decision = decideVersion(version.status, 'handToReview', version.id);
      if (!decision.ok) return;
      // Notify only when this batch's compare-and-set wrote the decided status. A publish
      // that committed after the read matches neither the update nor this guard.
      const wroteThisStatus = sql`EXISTS (SELECT 1 FROM video_versions WHERE id = ${version.id} AND status = ${decision.status})`;
      const inserts = await notifyAdmins('version_ready', version, at, {}, wroteThisStatus);
      await db.batch([
        db
          .update(videoVersions)
          .set({ status: decision.status, error: null })
          .where(
            and(
              eq(videoVersions.id, versionId),
              eq(videoVersions.status, version.status),
              sameRun(runId, version.workflowId),
            ),
          ),
        // The video follows only when the version update changed a row. A lost compare-and-set
        // (the version failed, or another run claimed it) leaves the video where it was.
        db
          .update(videos)
          .set({ status: 'needs_review', updatedAt: at })
          .where(
            and(
              eq(videos.id, version.videoId),
              inArray(videos.status, [...REVIEWABLE_VIDEO_STATUSES]),
              sql`changes() > 0`,
            ),
          ),
        ...inserts,
      ]);
    },

    async markFailed(versionId, error, at, runId?: string) {
      const [version] = await db
        .select({
          id: videoVersions.id,
          videoId: videoVersions.videoId,
          status: videoVersions.status,
          workflowId: videoVersions.workflowId,
        })
        .from(videoVersions)
        .where(eq(videoVersions.id, versionId))
        .limit(1);
      if (!version) return;
      const decision = decideVersion(version.status, 'fail', version.id);
      if (!decision.ok) return;
      // The workflow id is part of the dedupe key: a failure after a reprocess is a new run and notifies again.
      // The guard sees the status this batch wrote, so a lost race notifies nobody.
      // The run guard is the same idea for the status write: a late failure from the previous
      // workflow id must not match a version that is processing again under a new id.
      const wroteThisStatus = sql`EXISTS (SELECT 1 FROM video_versions WHERE id = ${version.id} AND status = ${decision.status})`;
      const inserts = await notifyAdmins(
        'version_failed',
        version,
        at,
        { workflowId: version.workflowId ?? '' },
        wroteThisStatus,
      );
      await db.batch([
        db
          .update(videoVersions)
          .set({ status: decision.status, error })
          .where(
            and(
              eq(videoVersions.id, versionId),
              eq(videoVersions.status, version.status),
              sameRun(runId, version.workflowId),
            ),
          ),
        ...inserts,
      ]);
    },
  };
}
