/** Ports: runtime-agnostic interfaces implemented by platform adapters (Cloudflare now, Node/Azure later). */

import type {
  Analysis,
  AnalysisVocab,
  AnalyzeInput,
  Transcription,
  TranscriptSegment,
} from './ai/types.js';
import type { Role } from './authz.js';
import type { Customer } from './detection/match.js';

export interface Clock {
  /** Current time as integer epoch milliseconds. */
  now(): number;
}

export interface Mailer {
  send(msg: { to: string; subject: string; html: string; text: string }): Promise<void>;
}

export interface Workflow {
  /**
   * Start the processing workflow for a video version.
   * `instanceId` is chosen by the caller and already stored on the version.
   * Resolves to that instance id.
   */
  start(versionId: string, instanceId: string): Promise<string>;
  /**
   * Optional instant event delivery (Cloudflare Workflows `sendEvent`) so a waiting pipeline wakes
   * up in milliseconds instead of sleeping until the next poll.
   */
  notify?(instanceId: string, eventType: string, payload?: unknown): Promise<void>;
}

/** Signs short-lived direct-to-R2 UploadPart URLs so browser bytes bypass the Worker proxy. */
export interface DirectUploadSigner {
  /** Exact scheme + host origin allowed in CSP `connect-src` for direct browser PUTs. */
  readonly origin: string;
  /** Signs a single multipart UploadPart PUT URL bound to `key`, `uploadId`, `partNumber`, and `contentLength`. */
  signUploadPart(input: {
    key: string;
    uploadId: string;
    partNumber: number;
    contentLength: number;
    expiresInSeconds: number;
  }): Promise<string>;
}

/** What an object store knows about an object without reading its body. */
export interface StoredObjectInfo {
  /** Total object size in bytes (also for a ranged read). */
  size: number;
  contentType: string;
  etag: string;
}

/** A byte range: `offset` to the end, `offset` plus `length`, or the last `suffix` bytes. */
export type ByteRange = { offset: number; length?: number } | { suffix: number };

export interface StoredObject extends StoredObjectInfo {
  body: ReadableStream<Uint8Array>;
  /** The bytes `body` carries; set only for a ranged read. */
  range?: { offset: number; length: number };
}

export type StorageBody = ReadableStream<Uint8Array> | Uint8Array | string;

/** Object store (R2 now, Blob Storage later). Keys are plain strings; see `storage-keys.ts`. */
export interface Storage {
  /**
   * `size` is the exact length in bytes of a stream body; the adapter fails the write if the stream carries
   * more or fewer. Required for a stream whose length the adapter cannot discover (see uploadPart).
   */
  put(key: string, body: StorageBody, opts: { contentType: string; size?: number }): Promise<void>;
  get(key: string, opts?: { range?: ByteRange }): Promise<StoredObject | null>;
  head(key: string): Promise<StoredObjectInfo | null>;
  /** Deleting a missing key is not an error. */
  delete(key: string): Promise<void>;
  /** Deletes every object whose key starts with `prefix`. */
  deletePrefix(prefix: string): Promise<void>;
  /** Every object whose key starts with `prefix` (all pages), in key order. */
  list(prefix: string): Promise<{ key: string; size: number }[]>;
  /** Starts a multipart upload and resolves to its upload id. */
  createMultipart(key: string, contentType: string): Promise<string>;
  /**
   * Stores one part (1-based). A stream body must come with `opts.size`, its exact length in bytes;
   * the adapter fails the upload if the stream carries more or fewer. Re-sending a part replaces it.
   */
  uploadPart(
    key: string,
    uploadId: string,
    partNumber: number,
    body: ReadableStream<Uint8Array> | Uint8Array,
    opts?: { size?: number },
  ): Promise<{ etag: string }>;
  /** `parts` in ascending part-number order. */
  completeMultipart(
    key: string,
    uploadId: string,
    parts: { partNumber: number; etag: string }[],
  ): Promise<void>;
  abortMultipart(key: string, uploadId: string): Promise<void>;
}

/** What the media container reports for a job. `unknown`: no such job, or the container is not reachable. */
export type MediaJobState = 'running' | 'done' | 'failed' | 'unknown';

export interface MediaJobStatus {
  state: MediaJobState;
  phase?: string;
  error?: string;
}

/** Runs the heavy media pipeline (transcode, keyframes, OCR) for one video version outside the Worker. */
export interface MediaJobs {
  /**
   * Starts (or, for the same `jobId`, re-confirms) the job. Resolves once the job is accepted; the outputs
   * appear under `outputPrefix` in storage, `analysis/media.json` last.
   */
  start(job: {
    jobId: string;
    versionId: string;
    sourceKey: string;
    outputPrefix: string;
    /** Workflow instance id, when present, so the container can post a completion callback. */
    runId?: string;
  }): Promise<void>;
  status(jobId: string): Promise<MediaJobStatus>;
}

export interface RateLimiter {
  /**
   * Records one hit against `key` in a fixed window of `windowMs` and says whether it is within `limit`.
   * Implementations must be atomic: concurrent hits never lose counts. A denied hit still counts.
   * `retryAfterMs` is 0 when allowed, otherwise the time until the current window ends.
   */
  hit(
    key: string,
    limit: number,
    windowMs: number,
  ): Promise<{ allowed: boolean; retryAfterMs: number }>;
}

export type OtpPurpose = 'staff' | 'viewer';

/** Identifies one OTP "slot": a new code for the same slot replaces the previous one. */
export interface OtpScope {
  purpose: OtpPurpose;
  /** Normalized (trimmed, lower-case) email. */
  email: string;
  /** Share the code unlocks (viewer purpose); null when not tied to a share. */
  shareId: string | null;
}

export interface OtpChallenge extends OtpScope {
  id: string;
  /** Hex HMAC-SHA256 of the code; the code itself is never stored. */
  codeHash: string;
  attempts: number;
  /** Epoch ms. */
  expiresAt: number;
  /** Epoch ms when consumed (successful verify) or invalidated (replaced by a newer code); null = still open. */
  consumedAt: number | null;
  createdAt: number;
}

export interface OtpStore {
  create(challenge: OtpChallenge): Promise<void>;
  /** Marks every open (unconsumed) challenge in the scope as consumed at `at`. */
  invalidateActive(scope: OtpScope, at: number): Promise<void>;
  /**
   * Invalidates every open challenge in the slot and inserts `challenge` as one atomic write.
   * When this resolves, that slot has one open code: `challenge`.
   */
  replaceActive(challenge: OtpChallenge): Promise<void>;
  /** Newest unconsumed challenge in the scope, expired or not (the caller judges expiry). */
  findLatestActive(scope: OtpScope): Promise<OtpChallenge | null>;
  /** Every unconsumed challenge in the scope, newest first, expired or not. */
  findActive(scope: OtpScope): Promise<OtpChallenge[]>;
  /** Atomically adds one attempt and resolves to the new total. */
  incrementAttempts(id: string): Promise<number>;
  /**
   * Adds one attempt to every open, unexpired challenge in the scope, in one write.
   * Resolves to those rows with their new totals. Empty when none were open and unexpired.
   */
  incrementOpenAttempts(
    scope: OtpScope,
    now: number,
  ): Promise<{ id: string; attempts: number; codeHash: string }[]>;
  /** Atomically consumes an open challenge; resolves false when it was already consumed. */
  consume(id: string, at: number): Promise<boolean>;
  /**
   * When one of `matchedIds` is still open in the scope, consumes every open challenge there
   * and resolves to the ids this call consumed. Otherwise resolves to an empty list.
   */
  consumeOpen(scope: OtpScope, matchedIds: readonly string[], at: number): Promise<string[]>;
}

/** A stored staff session. `idHash` is the HMAC of the cookie value; the cookie value itself is never stored. */
export interface SessionRecord {
  idHash: string;
  userId: string;
  /** Epoch ms. */
  createdAt: number;
  /** Epoch ms of the last recorded activity (written at most once per 5 minutes). */
  lastSeenAt: number;
  /** Epoch ms of the absolute lifetime end. */
  expiresAt: number;
  ipPrefix: string | null;
  userAgent: string | null;
}

/** The user columns a session needs to be resolved (read live on every request). */
export interface SessionUser {
  id: string;
  email: string;
  name: string | null;
  role: Role;
  /** Epoch ms when an admin disabled the account; null while active. */
  disabledAt: number | null;
}

export interface SessionStore {
  create(record: SessionRecord): Promise<void>;
  /** The session and its user, or null when there is no such session. */
  findWithUser(idHash: string): Promise<{ session: SessionRecord; user: SessionUser } | null>;
  /** Sets `lastSeenAt` (never moves it backwards). */
  touch(idHash: string, at: number): Promise<void>;
  delete(idHash: string): Promise<void>;
}

/** Speech-to-text, video analysis and embeddings (Workers AI now, Azure OpenAI later). */
export interface Ai {
  /** Transcribes one audio chunk; segment times are offset by `startMs` (the chunk's position in the video). */
  transcribe(audio: ArrayBuffer, startMs: number): Promise<Transcription>;
  /** One structured analysis call over transcript, screen text and keyframes. Throws AppError('validation') if the model cannot produce a valid answer. */
  analyze(input: AnalyzeInput): Promise<Analysis>;
  /** One 1024-dimensional vector per text, in order. */
  embed(texts: string[]): Promise<number[][]>;
}

/** Vector index over search chunks (Vectorize now, pgvector or similar later). Vectors are 1024-d, cosine. */
export interface SearchIndex {
  /** Inserts or replaces vectors by `id`; re-sending the same ids is safe. */
  upsert(chunks: { id: string; videoId: string; vector: number[] }[]): Promise<void>;
  /** The `topK` most similar chunks, best first; `score` is cosine similarity. */
  query(vector: number[], topK: number): Promise<{ id: string; score: number }[]>;
  /** Removes the vectors with these ids; unknown ids are ignored. (Vectorize deletes by id only.) */
  deleteByIds(ids: string[]): Promise<void>;
}

/** What the pipeline needs to know about the version it processes. */
export interface PipelineVersion {
  id: string;
  videoId: string;
  sourceKey: string | null;
  /** Current `videos.status` of the owning video. */
  videoStatus: string;
  /** Current `video_versions.status`. */
  status: string;
}

export interface PipelineMedia {
  durationMs: number;
  width: number;
  height: number;
  hlsPrefix: string | null;
  posterKey: string | null;
}

/** One line of on-screen text and the keyframe it was read from. */
export interface OcrLine {
  atMs: number;
  text: string;
  frameKey: string;
  confidence?: number;
}

/** The analysis facts the later pipeline steps read back. */
export interface StoredAnalysis {
  transcript: TranscriptSegment[];
  ocr: OcrLine[];
  summary: string | null;
}

export interface AnalysisRecord extends StoredAnalysis {
  chapters: { startMs: number; title: string }[];
  suggestions: {
    title?: string;
    description?: string;
    serviceLine?: string;
    offer?: string;
    useCases?: string[];
    language?: string;
    triage?: import('./ai/types.js').AnalysisTriage;
  };
  languageDetected: string;
}

export interface NewDetection {
  text: string;
  normalized: string;
  matchedCustomerId: string | null;
  source: 'speech' | 'screen';
  startMs: number;
  frameKey: string | null;
  confidence: number;
}

export interface NewChunk {
  /** Deterministic (version id plus position), so a re-run replaces instead of duplicating. */
  id: string;
  kind: 'transcript' | 'ocr' | 'summary';
  startMs: number | null;
  endMs: number | null;
  text: string;
}

/**
 * Outcome of one compare-and-set on a version.
 * `missing` — no such version. `rejected` — the state machine refused the event.
 * `lost` — the row no longer belongs to this run.
 */
export type PipelineWrite = { ok: true } | { ok: false; reason: 'missing' | 'rejected' | 'lost' };

/**
 * Persistence for the processing pipeline (D1 now). Every write is idempotent: running it again for the same
 * version leaves the same rows.
 */
export interface PipelineStore {
  getVersion(versionId: string): Promise<PipelineVersion | null>;
  /** Version status `processing`, error cleared. Applies only when `workflow_id` is `runId`. */
  markProcessing(versionId: string, runId?: string): Promise<PipelineWrite>;
  saveMedia(versionId: string, media: PipelineMedia): Promise<void>;
  /** Creates or replaces the version's analysis row. */
  saveAnalysis(versionId: string, analysis: AnalysisRecord, at: number): Promise<void>;
  getAnalysis(versionId: string): Promise<StoredAnalysis | null>;
  /** Active taxonomy term names, in display order. */
  loadVocab(): Promise<AnalysisVocab>;
  loadCustomers(): Promise<Customer[]>;
  /** Normalized names of organisations that are not customers. */
  loadIgnored(): Promise<string[]>;
  /** Replaces the version's detections (all `pending`) in one atomic write. */
  replaceDetections(
    version: { id: string; videoId: string },
    detections: NewDetection[],
  ): Promise<void>;
  /** Ids of the version's current search chunks (so the index step can prune vectors that stop existing). */
  chunkIds(versionId: string): Promise<string[]>;
  /** Replaces the version's search chunks (and so its full-text rows) in one atomic write. */
  replaceChunks(version: { id: string; videoId: string }, chunks: NewChunk[]): Promise<void>;
  /**
   * Version `needs_review`; the video too unless it is published, archived or deleted. Notifies every active
   * admin (`version_ready`, payload {videoId, versionId}) once per version.
   * Only the run whose id is already stored on the version can write this.
   */
  markReady(versionId: string, at: number, runId?: string): Promise<PipelineWrite>;
  /**
   * Version `failed` with `error`; notifies every active admin (`version_failed`) once per version.
   * Only the run whose id is already stored on the version can write this.
   */
  markFailed(versionId: string, error: string, at: number, runId?: string): Promise<PipelineWrite>;
}

/** Verifies a Cloudflare Access assertion (a signed JWT) for one application audience. */
export interface AccessVerifier {
  /** The normalized email of a valid token for `audience`; null for anything else (never throws). */
  verify(token: string, audience: string): Promise<string | null>;
}
