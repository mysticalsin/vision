import { sql } from 'drizzle-orm';
import {
  type AnySQLiteColumn,
  check,
  index,
  integer,
  primaryKey,
  real,
  sqliteTable,
  text,
  uniqueIndex,
} from 'drizzle-orm/sqlite-core';
import {
  QUESTION_STATUSES,
  RIGHTS_AUDIENCES,
  RIGHTS_STATUSES,
  type Citation,
  type Confidentiality,
  type ConnectionStatus,
  type DataSource,
  type FactCompany,
  type FactKind,
  type FieldRule,
  type KnowledgeAdapter,
  type KnowledgeKind,
  type KnowledgeLocator,
  type RightsChannel,
  type RightsFacts,
  type Role,
  type Section,
  type ServerType,
  type StoredUse,
} from '@vision/core';
import {
  ACTOR_TYPES,
  CHUNK_KINDS,
  DETECTION_SOURCES,
  DETECTION_STATUSES,
  OTP_PURPOSES,
  TAXONOMY_KINDS,
  UPLOAD_KINDS,
  VERSION_STATUSES,
  VIDEO_SECTIONS,
  VIDEO_STATUSES,
  VIEW_EVENT_TYPES,
  VIEWER_ORIGINS,
  type AnalysisSuggestions,
  type Chapter,
  type OcrItem,
  type TranscriptSegment,
  type UploadPart,
} from './types.js';

/**
 * Conventions: text ULID primary keys, integer epoch-millisecond timestamps,
 * booleans as integer 0/1, JSON as text. No SQL defaults for time or ids: callers pass them in.
 *
 * `search_fts` and `knowledge_fts` (FTS5) are deliberately NOT declared here; see migrations/0002_fts.sql
 * and migrations/0011_knowledge.sql.
 */

const id = () => text('id').primaryKey();
// nosemgrep: vision-sql-raw-non-literal -- column defaults are written in this file ('[]', '{}'); DDL cannot bind parameters.
const jsonDefault = (literal: string) => sql.raw(`'${literal}'`);

// ---------------------------------------------------------------- identity

export const users = sqliteTable(
  'users',
  {
    id: id(),
    email: text('email').notNull().unique(),
    name: text('name'),
    jobTitle: text('job_title'),
    role: text('role').$type<Role>().notNull().default('member'),
    createdAt: integer('created_at').notNull(),
    lastLoginAt: integer('last_login_at'),
    disabledAt: integer('disabled_at'),
  },
  (t) => [
    index('idx_users_created_at_id').on(t.createdAt, t.id),
    index('idx_users_active_admins')
      .on(t.id)
      .where(sql`${t.role} = 'admin' AND ${t.disabledAt} IS NULL`),
  ],
);

export const allowedDomains = sqliteTable('allowed_domains', {
  domain: text('domain').primaryKey(),
  createdAt: integer('created_at').notNull(),
  createdBy: text('created_by'),
});

export const sessions = sqliteTable(
  'sessions',
  {
    idHash: text('id_hash').primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => users.id),
    createdAt: integer('created_at').notNull(),
    lastSeenAt: integer('last_seen_at').notNull(),
    expiresAt: integer('expires_at').notNull(),
    ipPrefix: text('ip_prefix'),
    userAgent: text('user_agent'),
  },
  (t) => [
    index('idx_sessions_user_id').on(t.userId),
    index('idx_sessions_expires_at').on(t.expiresAt),
    index('idx_sessions_last_seen_at').on(t.lastSeenAt),
  ],
);

export const otpChallenges = sqliteTable(
  'otp_challenges',
  {
    id: id(),
    purpose: text('purpose', { enum: OTP_PURPOSES }).notNull(),
    email: text('email').notNull(),
    shareId: text('share_id').references((): AnySQLiteColumn => shares.id, { onDelete: 'cascade' }),
    codeHash: text('code_hash').notNull(),
    attempts: integer('attempts').notNull().default(0),
    expiresAt: integer('expires_at').notNull(),
    consumedAt: integer('consumed_at'),
    createdAt: integer('created_at').notNull(),
  },
  (t) => [
    index('idx_otp_challenges_email_purpose').on(t.email, t.purpose, t.createdAt),
    index('idx_otp_challenges_share_id').on(t.shareId),
    index('idx_otp_challenges_expires_at').on(t.expiresAt),
    index('idx_otp_challenges_created_at').on(t.createdAt),
    index('idx_otp_challenges_admin_link_hash')
      .on(t.codeHash)
      .where(sql`${t.purpose} = 'admin_link' AND ${t.consumedAt} IS NULL`),
  ],
);

export const rateLimits = sqliteTable(
  'rate_limits',
  {
    key: text('key').primaryKey(),
    windowStart: integer('window_start').notNull(),
    count: integer('count').notNull().default(0),
  },
  (t) => [index('idx_rate_limits_window_start').on(t.windowStart)],
);

// ---------------------------------------------------------------- taxonomy and customers

export const taxonomyTerms = sqliteTable(
  'taxonomy_terms',
  {
    id: id(),
    kind: text('kind', { enum: TAXONOMY_KINDS }).notNull(),
    name: text('name').notNull(),
    slug: text('slug').notNull(),
    position: integer('position').notNull().default(0),
    active: integer('active', { mode: 'boolean' }).notNull().default(true),
    createdAt: integer('created_at').notNull(),
  },
  (t) => [uniqueIndex('uq_taxonomy_terms_kind_slug').on(t.kind, t.slug)],
);

export const customers = sqliteTable(
  'customers',
  {
    id: id(),
    name: text('name').notNull(),
    aliases: text('aliases', { mode: 'json' })
      .$type<string[]>()
      .notNull()
      .default(jsonDefault('[]')),
    createdAt: integer('created_at').notNull(),
    createdBy: text('created_by'),
  },
  (t) => [index('idx_customers_name').on(t.name)],
);

export const ignoredOrgs = sqliteTable('ignored_orgs', {
  id: id(),
  name: text('name').notNull(),
  normalized: text('normalized').notNull().unique(),
  reason: text('reason'),
  createdAt: integer('created_at').notNull(),
  createdBy: text('created_by'),
});

// ---------------------------------------------------------------- videos

export const videos = sqliteTable(
  'videos',
  {
    id: id(),
    title: text('title').notNull(),
    description: text('description'),
    status: text('status', { enum: VIDEO_STATUSES }).notNull().default('processing'),
    section: text('section', { enum: VIDEO_SECTIONS }),
    serviceLineId: text('service_line_id').references(() => taxonomyTerms.id),
    offerId: text('offer_id').references(() => taxonomyTerms.id),
    language: text('language'),
    ownerUserId: text('owner_user_id').references(() => users.id),
    currentVersionId: text('current_version_id').references(
      (): AnySQLiteColumn => videoVersions.id,
      {
        onDelete: 'set null',
      },
    ),
    publishedVersionId: text('published_version_id').references(
      (): AnySQLiteColumn => videoVersions.id,
      { onDelete: 'set null' },
    ),
    createdAt: integer('created_at').notNull(),
    updatedAt: integer('updated_at').notNull(),
    publishedAt: integer('published_at'),
    archivedAt: integer('archived_at'),
    createdBy: text('created_by'),
    /** Server-set. Existing stories stay 0. A client boolean is never written here. */
    synthetic: integer('synthetic', { mode: 'boolean' }).notNull().default(false),
  },
  (t) => [
    index('idx_videos_status_published_at').on(t.status, t.publishedAt),
    index('idx_videos_section_status_published_at').on(t.section, t.status, t.publishedAt),
    index('idx_videos_service_line_id').on(t.serviceLineId),
    index('idx_videos_offer_id').on(t.offerId),
    index('idx_videos_owner_user_id').on(t.ownerUserId),
    check('videos_synthetic_check', sql`${t.synthetic} IN (0, 1)`),
    index('idx_videos_current_version_id').on(t.currentVersionId),
    index('idx_videos_published_version_id').on(t.publishedVersionId),
  ],
);

export const videoCustomers = sqliteTable(
  'video_customers',
  {
    videoId: text('video_id')
      .notNull()
      .references(() => videos.id, { onDelete: 'cascade' }),
    customerId: text('customer_id')
      .notNull()
      .references(() => customers.id, { onDelete: 'cascade' }),
  },
  (t) => [
    primaryKey({ columns: [t.videoId, t.customerId] }),
    index('idx_video_customers_customer_id').on(t.customerId),
  ],
);

export const videoUseCases = sqliteTable(
  'video_use_cases',
  {
    videoId: text('video_id')
      .notNull()
      .references(() => videos.id, { onDelete: 'cascade' }),
    termId: text('term_id')
      .notNull()
      .references(() => taxonomyTerms.id, { onDelete: 'cascade' }),
  },
  (t) => [
    primaryKey({ columns: [t.videoId, t.termId] }),
    index('idx_video_use_cases_term_id').on(t.termId),
  ],
);

export const videoVersions = sqliteTable(
  'video_versions',
  {
    id: id(),
    videoId: text('video_id')
      .notNull()
      .references(() => videos.id),
    number: integer('number').notNull(),
    status: text('status', { enum: VERSION_STATUSES }).notNull().default('uploading'),
    sourceKey: text('source_key'),
    sourceSize: integer('source_size'),
    sourceName: text('source_name'),
    durationMs: integer('duration_ms'),
    width: integer('width'),
    height: integer('height'),
    hlsPrefix: text('hls_prefix'),
    posterKey: text('poster_key'),
    workflowId: text('workflow_id'),
    error: text('error'),
    createdAt: integer('created_at').notNull(),
    createdBy: text('created_by'),
  },
  // The unique (video_id, number) index also serves video_id lookups.
  (t) => [uniqueIndex('uq_video_versions_video_number').on(t.videoId, t.number)],
);

export const videoAnalysis = sqliteTable('video_analysis', {
  versionId: text('version_id')
    .primaryKey()
    .references(() => videoVersions.id),
  transcript: text('transcript', { mode: 'json' }).$type<TranscriptSegment[]>(),
  ocr: text('ocr', { mode: 'json' }).$type<OcrItem[]>(),
  summary: text('summary'),
  chapters: text('chapters', { mode: 'json' }).$type<Chapter[]>(),
  suggestions: text('suggestions', { mode: 'json' }).$type<AnalysisSuggestions>(),
  languageDetected: text('language_detected'),
  models: text('models', { mode: 'json' }).$type<Record<string, string>>(),
  createdAt: integer('created_at').notNull(),
});

export const detections = sqliteTable(
  'detections',
  {
    id: id(),
    versionId: text('version_id')
      .notNull()
      .references(() => videoVersions.id),
    videoId: text('video_id')
      .notNull()
      .references(() => videos.id),
    text: text('text').notNull(),
    normalized: text('normalized').notNull(),
    matchedCustomerId: text('matched_customer_id').references(() => customers.id),
    source: text('source', { enum: DETECTION_SOURCES }).notNull(),
    startMs: integer('start_ms'),
    frameKey: text('frame_key'),
    confidence: real('confidence'),
    status: text('status', { enum: DETECTION_STATUSES }).notNull().default('pending'),
    resolvedBy: text('resolved_by'),
    resolvedAt: integer('resolved_at'),
    resolutionNote: text('resolution_note'),
  },
  (t) => [
    index('idx_detections_version_id').on(t.versionId),
    index('idx_detections_version_start').on(t.versionId, t.startMs, t.id),
    index('idx_detections_video_id_status').on(t.videoId, t.status),
    index('idx_detections_matched_customer_id').on(t.matchedCustomerId),
  ],
);

export const sourceFiles = sqliteTable(
  'source_files',
  {
    id: id(),
    videoId: text('video_id')
      .notNull()
      .references(() => videos.id),
    key: text('key').notNull(),
    name: text('name').notNull(),
    size: integer('size').notNull(),
    contentType: text('content_type'),
    createdAt: integer('created_at').notNull(),
    createdBy: text('created_by'),
  },
  (t) => [index('idx_source_files_video_id').on(t.videoId)],
);

/** Multipart whose upload row is gone and whose abort failed. Retention retries it. */
export const uploadAborts = sqliteTable(
  'upload_aborts',
  {
    id: id(),
    key: text('key').notNull(),
    r2UploadId: text('r2_upload_id').notNull().unique(),
    /** The uploading user's id. Never an email. Null only when that upload had no creator. */
    ownerId: text('owner_id'),
    /** Failed retries so far. The lease that runs the retry adds one. */
    attempts: integer('attempts').notNull().default(0),
    /** Set while a retention run is aborting this row. Null when nobody holds it. */
    claimedAt: integer('claimed_at'),
    createdAt: integer('created_at').notNull(),
  },
  (t) => [
    index('idx_upload_aborts_created_at').on(t.createdAt),
    index('idx_upload_aborts_owner_id').on(t.ownerId),
  ],
);

export const uploads = sqliteTable(
  'uploads',
  {
    id: id(),
    kind: text('kind', { enum: UPLOAD_KINDS }).notNull(),
    key: text('key').notNull(),
    r2UploadId: text('r2_upload_id'),
    videoId: text('video_id').references(() => videos.id),
    filename: text('filename').notNull(),
    size: integer('size'),
    contentType: text('content_type'),
    partSize: integer('part_size'),
    parts: text('parts', { mode: 'json' }).$type<UploadPart[]>(),
    createdBy: text('created_by'),
    createdAt: integer('created_at').notNull(),
    /** Set while a completion is in progress. Null when the upload is open or the claim was released. */
    claimedAt: integer('claimed_at'),
    completedAt: integer('completed_at'),
    /** Set when this upload creates a story. A new version does not change the story. */
    synthetic: integer('synthetic', { mode: 'boolean' }).notNull().default(false),
  },
  (t) => [
    index('idx_uploads_video_id').on(t.videoId),
    index('idx_uploads_created_at').on(t.createdAt),
  ],
);

// ---------------------------------------------------------------- sharing (Screenings)

export const shares = sqliteTable(
  'shares',
  {
    id: id(),
    tokenHash: text('token_hash').notNull().unique(),
    /** The token sealed with AES-GCM (see core `encryptShareToken`) so its creator can copy the link again. Null on older rows. */
    tokenEnc: text('token_enc'),
    createdBy: text('created_by')
      .notNull()
      .references(() => users.id),
    title: text('title'),
    message: text('message'),
    expiresAt: integer('expires_at'),
    revokedAt: integer('revoked_at'),
    watermark: integer('watermark', { mode: 'boolean' }).notNull().default(true),
    namedAckAt: integer('named_ack_at'),
    flaggedAt: integer('flagged_at'),
    /** Exact viewer domains (JSON array); null = no organisation lock. Invited recipients are always let in. */
    domainLock: text('domain_lock', { mode: 'json' }).$type<string[]>(),
    /**
     * `email`: watch needs an email code (or Cloudflare Access PIN).
     * `public`: the link itself is enough. Existing rows default to `email`.
     */
    accessMode: text('access_mode', { enum: ['email', 'public'] })
      .notNull()
      .default('email'),
    createdAt: integer('created_at').notNull(),
  },
  (t) => [
    index('idx_shares_created_by_created_at').on(t.createdBy, t.createdAt),
    index('idx_shares_created_at_id').on(t.createdAt, t.id),
  ],
);

export const shareItems = sqliteTable(
  'share_items',
  {
    shareId: text('share_id')
      .notNull()
      .references(() => shares.id, { onDelete: 'cascade' }),
    videoId: text('video_id')
      .notNull()
      .references(() => videos.id),
    position: integer('position').notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.shareId, t.videoId] }),
    index('idx_share_items_video_id').on(t.videoId),
  ],
);

export const shareRecipients = sqliteTable(
  'share_recipients',
  {
    shareId: text('share_id')
      .notNull()
      .references(() => shares.id, { onDelete: 'cascade' }),
    email: text('email').notNull(),
    invitedAt: integer('invited_at').notNull(),
  },
  (t) => [primaryKey({ columns: [t.shareId, t.email] })],
);

// ---------------------------------------------------------------- screening rooms

/** The rights and freshness record an owner keeps per story. No row = `unreviewed`; nothing here is inferred. */
export const videoRights = sqliteTable('video_rights', {
  videoId: text('video_id')
    .primaryKey()
    .references(() => videos.id, { onDelete: 'cascade' }),
  status: text('status', { enum: RIGHTS_STATUSES }).notNull().default('unreviewed'),
  audience: text('audience', { enum: RIGHTS_AUDIENCES }),
  channels: text('channels', { mode: 'json' })
    .$type<RightsChannel[]>()
    .notNull()
    .default(jsonDefault('[]')),
  evidenceSource: text('evidence_source'),
  evidenceDate: integer('evidence_date'),
  caveats: text('caveats'),
  approvedVersionId: text('approved_version_id').references(() => videoVersions.id, {
    onDelete: 'set null',
  }),
  reviewDueAt: integer('review_due_at'),
  expiresAt: integer('expires_at'),
  ownerRole: text('owner_role'),
  updatedAt: integer('updated_at').notNull(),
  updatedBy: text('updated_by'),
});

export const viewers = sqliteTable(
  'viewers',
  {
    id: id(),
    shareId: text('share_id')
      .notNull()
      .references(() => shares.id, { onDelete: 'cascade' }),
    email: text('email').notNull(),
    domain: text('domain').notNull(),
    origin: text('origin', { enum: VIEWER_ORIGINS }).notNull(),
    firstVerifiedAt: integer('first_verified_at').notNull(),
    lastSeenAt: integer('last_seen_at').notNull(),
  },
  // The unique (share_id, email) index also serves "viewers by share_id".
  (t) => [
    uniqueIndex('uq_viewers_share_email').on(t.shareId, t.email),
    index('idx_viewers_first_verified_at').on(t.firstVerifiedAt),
    index('idx_viewers_share_last_seen').on(t.shareId, t.lastSeenAt, t.id),
  ],
);

export const viewerSessions = sqliteTable(
  'viewer_sessions',
  {
    idHash: text('id_hash').primaryKey(),
    viewerId: text('viewer_id')
      .notNull()
      .references(() => viewers.id, { onDelete: 'cascade' }),
    shareId: text('share_id')
      .notNull()
      .references(() => shares.id, { onDelete: 'cascade' }),
    expiresAt: integer('expires_at').notNull(),
    createdAt: integer('created_at').notNull(),
  },
  (t) => [
    index('idx_viewer_sessions_viewer_id').on(t.viewerId),
    index('idx_viewer_sessions_share_id').on(t.shareId),
    index('idx_viewer_sessions_expires_at').on(t.expiresAt),
  ],
);

export const viewEvents = sqliteTable(
  'view_events',
  {
    id: id(),
    shareId: text('share_id')
      .notNull()
      .references(() => shares.id),
    viewerId: text('viewer_id')
      .notNull()
      .references(() => viewers.id),
    videoId: text('video_id')
      .notNull()
      .references(() => videos.id),
    type: text('type', { enum: VIEW_EVENT_TYPES }).notNull(),
    positionMs: integer('position_ms').notNull().default(0),
    watchedMs: integer('watched_ms').notNull().default(0),
    createdAt: integer('created_at').notNull(),
  },
  (t) => [
    index('idx_view_events_share_id_created_at').on(t.shareId, t.createdAt),
    index('idx_view_events_viewer_id').on(t.viewerId),
    index('idx_view_events_video_id').on(t.videoId),
    index('idx_view_events_created_at').on(t.createdAt),
  ],
);

/** A buyer's question on one link: private to the asking viewer and the link's staff. */
export const shareQuestions = sqliteTable(
  'share_questions',
  {
    id: id(),
    shareId: text('share_id')
      .notNull()
      .references(() => shares.id, { onDelete: 'cascade' }),
    viewerId: text('viewer_id')
      .notNull()
      .references(() => viewers.id, { onDelete: 'cascade' }),
    videoId: text('video_id').references(() => videos.id, { onDelete: 'set null' }),
    body: text('body').notNull(),
    status: text('status', { enum: QUESTION_STATUSES }).notNull().default('open'),
    answer: text('answer'),
    answeredBy: text('answered_by').references(() => users.id, { onDelete: 'set null' }),
    answeredAt: integer('answered_at'),
    resolvedAt: integer('resolved_at'),
    createdAt: integer('created_at').notNull(),
  },
  (t) => [
    index('idx_share_questions_share_id_created_at').on(t.shareId, t.createdAt),
    index('idx_share_questions_viewer_id').on(t.viewerId),
    index('idx_share_questions_created_at_id').on(t.createdAt, t.id),
  ],
);

/** Append-only consent receipts; the latest one for the current policy version is the viewer's choice. */
export const viewerConsents = sqliteTable(
  'viewer_consents',
  {
    id: id(),
    viewerId: text('viewer_id')
      .notNull()
      .references(() => viewers.id, { onDelete: 'cascade' }),
    analytics: integer('analytics', { mode: 'boolean' }).notNull(),
    policyVersion: text('policy_version').notNull(),
    decidedAt: integer('decided_at').notNull(),
  },
  (t) => [
    index('idx_viewer_consents_viewer_id_decided_at').on(t.viewerId, t.decidedAt),
    index('idx_viewer_consents_decided').on(t.decidedAt, t.id),
    index('idx_viewer_consents_viewer_policy_decided').on(
      t.viewerId,
      t.policyVersion,
      t.decidedAt,
      t.id,
      t.analytics,
    ),
  ],
);

export const viewStats = sqliteTable(
  'view_stats',
  {
    shareId: text('share_id')
      .notNull()
      .references(() => shares.id, { onDelete: 'cascade' }),
    viewerId: text('viewer_id')
      .notNull()
      .references(() => viewers.id, { onDelete: 'cascade' }),
    videoId: text('video_id')
      .notNull()
      .references(() => videos.id),
    opens: integer('opens').notNull().default(0),
    plays: integer('plays').notNull().default(0),
    watchedMs: integer('watched_ms').notNull().default(0),
    maxPositionMs: integer('max_position_ms').notNull().default(0),
    completed: integer('completed', { mode: 'boolean' }).notNull().default(false),
    lastAt: integer('last_at').notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.shareId, t.viewerId, t.videoId] }),
    index('idx_view_stats_viewer_id').on(t.viewerId),
    index('idx_view_stats_video_id').on(t.videoId),
  ],
);

// ---------------------------------------------------------------- platform

export const notifications = sqliteTable(
  'notifications',
  {
    id: id(),
    userId: text('user_id')
      .notNull()
      .references(() => users.id),
    kind: text('kind').notNull(),
    payload: text('payload', { mode: 'json' }).$type<Record<string, unknown>>(),
    createdAt: integer('created_at').notNull(),
    readAt: integer('read_at'),
  },
  (t) => [
    index('idx_notifications_user_id_read_at').on(t.userId, t.readAt, t.createdAt),
    index('idx_notifications_user_created').on(t.userId, t.createdAt, t.id),
    index('idx_notifications_read_at')
      .on(t.readAt)
      .where(sql`${t.readAt} IS NOT NULL`),
  ],
);

/**
 * One erase per tenant and address. Written before any other change. `email_sha256` holds
 * HMAC-SHA256 under an HKDF-SHA-256 subkey of OTP_PEPPER (info `vision.privacy.erase.v1`),
 * of `privacy.erase:` plus the tenant plus the lowercased, normalised address. It is not a
 * plain SHA-256 of the address and not an HMAC under the raw pepper.
 * `r2_keys` is the object list captured then, so a retry does not have to rediscover it after redaction.
 * `attempts` counts runs; the completion audit is a separate row, written once. A finished row is deleted
 * at 24 hours (`completed_at <= now - 24h`). An open row, or a finished row with no completed time, is
 * deleted at 7 days.
 */
export const privacyEraseJobs = sqliteTable(
  'privacy_erase_jobs',
  {
    tenantId: text('tenant_id').notNull(),
    actorId: text('actor_id').notNull(),
    emailSha256: text('email_sha256').notNull(),
    status: text('status', { enum: ['open', 'complete'] }).notNull(),
    r2Keys: text('r2_keys', { mode: 'json' }).$type<string[]>().notNull(),
    vectorIds: text('vector_ids', { mode: 'json' }).$type<string[]>().notNull(),
    viewers: integer('viewers').notNull(),
    attempts: integer('attempts').notNull(),
    startedAt: integer('started_at').notNull(),
    completedAt: integer('completed_at'),
  },
  (t) => [
    primaryKey({ columns: [t.tenantId, t.emailSha256] }),
    check('privacy_erase_jobs_status_check', sql`${t.status} IN ('open', 'complete')`),
  ],
);

export const auditLog = sqliteTable(
  'audit_log',
  {
    id: id(),
    actorType: text('actor_type', { enum: ACTOR_TYPES }).notNull(),
    actorId: text('actor_id'),
    action: text('action').notNull(),
    targetType: text('target_type'),
    targetId: text('target_id'),
    metadata: text('metadata', { mode: 'json' }).$type<Record<string, unknown>>(),
    ipPrefix: text('ip_prefix'),
    createdAt: integer('created_at').notNull(),
  },
  (t) => [
    index('idx_audit_log_created_at').on(t.createdAt),
    index('idx_audit_log_target').on(t.targetType, t.targetId),
    index('idx_audit_log_actor').on(t.actorType, t.actorId),
    index('idx_audit_log_action_created').on(t.action, t.createdAt, t.id),
  ],
);

export const settings = sqliteTable('settings', {
  key: text('key').primaryKey(),
  value: text('value', { mode: 'json' }).$type<unknown>().notNull(),
});

/** Chunks of searchable text. Mirrored into the `search_fts` FTS5 table by triggers (migration 0002). */
export const searchChunks = sqliteTable(
  'search_chunks',
  {
    id: id(),
    videoId: text('video_id')
      .notNull()
      .references(() => videos.id),
    versionId: text('version_id')
      .notNull()
      .references(() => videoVersions.id),
    kind: text('kind', { enum: CHUNK_KINDS }).notNull(),
    startMs: integer('start_ms'),
    endMs: integer('end_ms'),
    text: text('text').notNull(),
  },
  (t) => [
    index('idx_search_chunks_video_id').on(t.videoId),
    index('idx_search_chunks_version_id').on(t.versionId),
  ],
);

// ---------------------------------------------------------------- MCP connections

export const mcpAllowlist = sqliteTable('mcp_allowlist', {
  origin: text('origin').primaryKey(),
  createdAt: integer('created_at').notNull(),
  createdBy: text('created_by')
    .notNull()
    .references(() => users.id),
});

export const mcpConnections = sqliteTable(
  'mcp_connections',
  {
    id: id(),
    name: text('name').notNull().unique(),
    description: text('description').notNull(),
    serverType: text('server_type').$type<ServerType>().notNull(),
    serverUrl: text('server_url').notNull(),
    authMethod: text('auth_method').notNull(),
    status: text('status').$type<ConnectionStatus>().notNull(),
    active: integer('active', { mode: 'boolean' }).notNull(),
    permission: text('permission').notNull(),
    clientFacingAllowed: integer('client_facing_allowed', { mode: 'boolean' })
      .notNull()
      .default(false),
    dataSources: text('data_sources', { mode: 'json' })
      .$type<DataSource[]>()
      .notNull()
      .default(jsonDefault('[]')),
    allowedUses: text('allowed_uses', { mode: 'json' })
      .$type<StoredUse[]>()
      .notNull()
      .default(jsonDefault('[]')),
    responsibleUserId: text('responsible_user_id')
      .notNull()
      .references(() => users.id),
    credentialCiphertext: text('credential_ciphertext'),
    credentialSetAt: integer('credential_set_at'),
    credentialSetBy: text('credential_set_by').references(() => users.id),
    lastSuccessAt: integer('last_success_at'),
    lastRequestAt: integer('last_request_at'),
    lastErrorClass: text('last_error_class'),
    tools: text('tools', { mode: 'json' }).$type<string[]>().notNull().default(jsonDefault('[]')),
    createdAt: integer('created_at').notNull(),
    createdBy: text('created_by')
      .notNull()
      .references(() => users.id),
    updatedAt: integer('updated_at').notNull(),
    updatedBy: text('updated_by')
      .notNull()
      .references(() => users.id),
  },
  (t) => [
    index('idx_mcp_connections_status').on(t.status),
    index('idx_mcp_connections_responsible_user_id').on(t.responsibleUserId),
    check(
      'mcp_connections_status_check',
      sql`${t.status} IN ('not_connected', 'connected', 'connection_error', 'expired_credentials', 'disabled')`,
    ),
    check(
      'mcp_connections_server_type_check',
      sql`${t.serverType} IN ('outline', 'http', 'other')`,
    ),
  ],
);

export const mcpTestResults = sqliteTable(
  'mcp_test_results',
  {
    id: id(),
    connectionId: text('connection_id')
      .notNull()
      .references(() => mcpConnections.id, { onDelete: 'cascade' }),
    actorId: text('actor_id')
      .notNull()
      .references(() => users.id),
    startedAt: integer('started_at').notNull(),
    elapsedMs: integer('elapsed_ms').notNull(),
    outcome: text('outcome').notNull(),
    toolCount: integer('tool_count').notNull(),
    toolNames: text('tool_names', { mode: 'json' }).$type<string[]>().notNull(),
    attribution: text('attribution', { mode: 'json' }).$type<unknown>().notNull(),
    errorClass: text('error_class'),
  },
  (t) => [index('idx_mcp_test_results_connection_started').on(t.connectionId, t.startedAt)],
);

/** Development-only mail outbox (the dev Mailer adapter writes here). */
export const devOutbox = sqliteTable(
  'dev_outbox',
  {
    id: id(),
    toEmail: text('to_email').notNull(),
    subject: text('subject').notNull(),
    html: text('html').notNull(),
    text: text('text').notNull(),
    createdAt: integer('created_at').notNull(),
  },
  (t) => [
    index('idx_dev_outbox_created_at').on(t.createdAt),
    index('idx_dev_outbox_to_created').on(t.toEmail, t.createdAt, t.id),
  ],
);

/** One problem template per screening. `synthetic` is set by the server, never by a client field. */
export const problemTemplates = sqliteTable(
  'problem_templates',
  {
    id: id(),
    shareId: text('share_id')
      .notNull()
      .references(() => shares.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    problemStatement: text('problem_statement').notNull(),
    assumptions: text('assumptions').notNull(),
    synthetic: integer('synthetic', { mode: 'boolean' }).notNull(),
    status: text('status', { enum: ['draft', 'approved'] })
      .notNull()
      .default('draft'),
    approvedBy: text('approved_by').references(() => users.id, { onDelete: 'set null' }),
    approvedAt: integer('approved_at'),
    firstStoredAt: integer('first_stored_at').notNull(),
  },
  (t) => [
    uniqueIndex('problem_templates_share_id_unique').on(t.shareId),
    check('problem_templates_synthetic_check', sql`${t.synthetic} IN (0, 1)`),
    check('problem_templates_status_check', sql`${t.status} IN ('draft', 'approved')`),
  ],
);

export const proofBindings = sqliteTable(
  'proof_bindings',
  {
    id: id(),
    templateId: text('template_id')
      .notNull()
      .references(() => problemTemplates.id, { onDelete: 'cascade' }),
    videoId: text('video_id')
      .notNull()
      .references(() => videos.id, { onDelete: 'cascade' }),
    boundBy: text('bound_by').references(() => users.id, { onDelete: 'set null' }),
    boundAt: integer('bound_at').notNull(),
    firstStoredAt: integer('first_stored_at').notNull(),
  },
  (t) => [uniqueIndex('proof_bindings_template_id_unique').on(t.templateId)],
);

export const assumptionEntries = sqliteTable(
  'assumption_entries',
  {
    id: id(),
    shareId: text('share_id')
      .notNull()
      .references(() => shares.id, { onDelete: 'cascade' }),
    viewerId: text('viewer_id')
      .notNull()
      .references(() => viewers.id, { onDelete: 'cascade' }),
    assumptionId: text('assumption_id').notNull(),
    value: real('value').notNull(),
    unit: text('unit').notNull(),
    firstStoredAt: integer('first_stored_at').notNull(),
  },
  (t) => [
    uniqueIndex('assumption_entries_buyer_assumption').on(t.shareId, t.viewerId, t.assumptionId),
    index('idx_assumption_entries_viewer_id').on(t.viewerId),
    index('idx_assumption_entries_first_stored').on(t.firstStoredAt, t.id),
  ],
);

export const calculatorOpens = sqliteTable(
  'calculator_opens',
  {
    shareId: text('share_id')
      .notNull()
      .references(() => shares.id, { onDelete: 'cascade' }),
    viewerId: text('viewer_id')
      .notNull()
      .references(() => viewers.id, { onDelete: 'cascade' }),
    firstStoredAt: integer('first_stored_at').notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.shareId, t.viewerId] }),
    index('idx_calculator_opens_viewer_id').on(t.viewerId),
    index('idx_calculator_opens_first_stored').on(t.firstStoredAt, t.shareId, t.viewerId),
  ],
);

export const championBriefs = sqliteTable(
  'champion_briefs',
  {
    id: id(),
    shareId: text('share_id')
      .notNull()
      .references(() => shares.id, { onDelete: 'cascade' }),
    viewerId: text('viewer_id')
      .notNull()
      .references(() => viewers.id, { onDelete: 'cascade' }),
    status: text('status', { enum: ['draft', 'released'] })
      .notNull()
      .default('draft'),
    body: text('body').notNull(),
    firstStoredAt: integer('first_stored_at').notNull(),
    releasedBy: text('released_by').references(() => users.id, { onDelete: 'set null' }),
    releasedAt: integer('released_at'),
  },
  (t) => [
    uniqueIndex('champion_briefs_buyer').on(t.shareId, t.viewerId),
    index('idx_champion_briefs_viewer_id').on(t.viewerId),
    index('idx_champion_briefs_first_stored').on(t.firstStoredAt, t.id),
    check('champion_briefs_status_check', sql`${t.status} IN ('draft', 'released')`),
  ],
);

export const roles = sqliteTable(
  'roles',
  {
    id: text('id').primaryKey(),
    name: text('name').notNull(),
    system: integer('system', { mode: 'boolean' }).notNull(),
    createdBy: text('created_by').references(() => users.id, { onDelete: 'set null' }),
    updatedBy: text('updated_by').references(() => users.id, { onDelete: 'set null' }),
    createdAt: integer('created_at').notNull(),
    updatedAt: integer('updated_at').notNull(),
  },
  (t) => [
    uniqueIndex('roles_name_unique').on(t.name),
    check('roles_system_check', sql`${t.system} IN (0, 1)`),
  ],
);

export const roleSections = sqliteTable(
  'role_sections',
  {
    roleId: text('role_id')
      .notNull()
      .references(() => roles.id, { onDelete: 'cascade' }),
    section: text('section').notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.roleId, t.section] }),
    check(
      'role_sections_section_check',
      sql`${t.section} IN ('videos', 'shares', 'bid', 'bid.qualify', 'bid.solution', 'bid.pricing', 'bid.pricing.approve', 'bid.drafting', 'bid.reviews', 'bid.approve', 'winloss', 'knowledge', 'access.admin', 'platform.admin')`,
    ),
  ],
);

export const userRoles = sqliteTable(
  'user_roles',
  {
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    roleId: text('role_id')
      .notNull()
      .references(() => roles.id, { onDelete: 'cascade' }),
    grantedBy: text('granted_by').references(() => users.id, { onDelete: 'set null' }),
    grantedAt: integer('granted_at').notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.userId, t.roleId] }),
    index('idx_user_roles_role_id').on(t.roleId),
  ],
);

export const accessRegionMap = sqliteTable(
  'access_region_map',
  {
    mappingVersion: integer('mapping_version').notNull(),
    kind: text('kind').notNull(),
    value: text('value').notNull(),
    region: text('region').notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.mappingVersion, t.kind, t.value] }),
    check('access_region_map_kind_check', sql`${t.kind} IN ('location', 'team', 'powerbi')`),
  ],
);

export const accessScopes = sqliteTable('access_scopes', {
  userId: text('user_id')
    .primaryKey()
    .references(() => users.id, { onDelete: 'cascade' }),
  regions: text('regions', { mode: 'json' }).$type<'all' | string[]>().notNull(),
  director: integer('director', { mode: 'boolean' }).notNull(),
  computedAt: integer('computed_at').notNull(),
  expiresAt: integer('expires_at').notNull(),
});

export const scopeDecisions = sqliteTable(
  'scope_decisions',
  {
    id: id(),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    inputs: text('inputs', { mode: 'json' }).$type<unknown>().notNull(),
    mappingVersion: integer('mapping_version').notNull(),
    result: text('result', { mode: 'json' }).$type<unknown>().notNull(),
    reason: text('reason'),
    computedAt: integer('computed_at').notNull(),
  },
  (t) => [
    index('idx_scope_decisions_user').on(t.userId, t.computedAt),
    index('idx_scope_decisions_computed_at').on(t.computedAt),
  ],
);

export const scopeReviews = sqliteTable(
  'scope_reviews',
  {
    id: id(),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    reason: text('reason').notNull(),
    status: text('status', { enum: ['open', 'resolved'] }).notNull(),
    exceptionRegions: text('exception_regions', { mode: 'json' }).$type<string[] | null>(),
    exceptionExpiresAt: integer('exception_expires_at'),
    resolvedBy: text('resolved_by').references(() => users.id, { onDelete: 'set null' }),
    resolutionReason: text('resolution_reason'),
    createdAt: integer('created_at').notNull(),
    resolvedAt: integer('resolved_at'),
  },
  (t) => [
    index('idx_scope_reviews_user').on(t.userId, t.status),
    index('idx_scope_reviews_status_created').on(t.status, t.createdAt),
    uniqueIndex('scope_reviews_one_open')
      .on(t.userId, t.reason)
      .where(sql`${t.status} = 'open'`),
    check('scope_reviews_status_check', sql`${t.status} IN ('open', 'resolved')`),
  ],
);

/** Content-free first-seen key. No value, unit, body, or brief text. */
export const buyerContentClock = sqliteTable(
  'buyer_content_clock',
  {
    kind: text('kind').notNull(),
    key: text('key').notNull(),
    firstStoredAt: integer('first_stored_at').notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.kind, t.key] }),
    index('idx_buyer_content_clock_first_stored').on(t.firstStoredAt, t.kind, t.key),
    check(
      'buyer_content_clock_kind_check',
      sql`${t.kind} IN ('entry', 'open', 'brief', 'question')`,
    ),
  ],
);

// ---------------------------------------------------------------- knowledge
// `knowledge_fts` (FTS5) is deliberately not declared here; see migrations/0011_knowledge.sql.

export const knowledgeSources = sqliteTable(
  'knowledge_sources',
  {
    id: id(),
    tenantId: text('tenant_id').notNull(),
    adapter: text('adapter').$type<KnowledgeAdapter>().notNull(),
    name: text('name').notNull(),
    createdAt: integer('created_at').notNull(),
    createdBy: text('created_by')
      .notNull()
      .references(() => users.id),
  },
  (t) => [
    uniqueIndex('uq_knowledge_sources_tenant_adapter').on(t.tenantId, t.adapter, t.name),
    index('idx_knowledge_sources_tenant').on(t.tenantId),
    check('knowledge_sources_adapter_check', sql`${t.adapter} IN ('upload', 'mcp', 'graph')`),
  ],
);

export const sourceItems = sqliteTable(
  'source_items',
  {
    id: id(),
    tenantId: text('tenant_id').notNull(),
    sourceId: text('source_id')
      .notNull()
      .references(() => knowledgeSources.id),
    adapter: text('adapter').$type<KnowledgeAdapter>().notNull(),
    kind: text('kind').$type<KnowledgeKind>().notNull(),
    label: text('label').$type<DataSource>().notNull(),
    confidentiality: text('confidentiality').$type<Confidentiality>().notNull(),
    region: text('region'),
    client: text('client'),
    sector: text('sector'),
    year: integer('year'),
    locator: text('locator', { mode: 'json' }).$type<KnowledgeLocator>().notNull(),
    title: text('title').notNull(),
    webUrl: text('web_url'),
    author: text('author'),
    sourceModifiedAt: integer('source_modified_at'),
    retrievedAt: integer('retrieved_at').notNull(),
    retrievedBy: text('retrieved_by')
      .notNull()
      .references(() => users.id),
    ownerUserId: text('owner_user_id')
      .notNull()
      .references(() => users.id),
    contentSha256: text('content_sha256').notNull(),
    rights: text('rights', { mode: 'json' }).$type<RightsFacts>().notNull(),
    createdAt: integer('created_at').notNull(),
    updatedAt: integer('updated_at').notNull(),
  },
  (t) => [
    uniqueIndex('uq_source_items_owner_sha').on(t.tenantId, t.ownerUserId, t.contentSha256),
    index('idx_source_items_source').on(t.sourceId),
    index('idx_source_items_owner').on(t.ownerUserId),
    index('idx_source_items_filters').on(t.tenantId, t.kind, t.label, t.region, t.year),
    index('idx_source_items_tenant_sha').on(t.tenantId, t.contentSha256),
    index('idx_source_items_tenant_retrieved').on(t.tenantId, t.retrievedAt, t.id),
    check('source_items_adapter_check', sql`${t.adapter} IN ('upload', 'mcp', 'graph')`),
    check(
      'source_items_kind_check',
      sql`${t.kind} IN ('proposal', 'success_story', 'rfp', 'company_fact', 'crm_record', 'other')`,
    ),
    check(
      'source_items_label_check',
      sql`${t.label} IN ('sales_knowledge', 'client_references', 'case_studies', 'recruitment', 'internal_processes', 'project_records', 'marketing', 'confidential_customer')`,
    ),
    check(
      'source_items_confidentiality_check',
      sql`${t.confidentiality} IN ('internal', 'named_client', 'external')`,
    ),
    check(
      'source_items_year_check',
      sql`${t.year} IS NULL OR (${t.year} >= 1900 AND ${t.year} <= 2100)`,
    ),
  ],
);

export const itemVersions = sqliteTable(
  'item_versions',
  {
    id: id(),
    tenantId: text('tenant_id').notNull(),
    itemId: text('item_id')
      .notNull()
      .references(() => sourceItems.id, { onDelete: 'cascade' }),
    contentSha256: text('content_sha256').notNull(),
    byteSize: integer('byte_size').notNull(),
    mediaType: text('media_type').notNull(),
    createdAt: integer('created_at').notNull(),
    retrievedAt: integer('retrieved_at').notNull(),
    retrievedBy: text('retrieved_by')
      .notNull()
      .references(() => users.id),
  },
  (t) => [
    uniqueIndex('uq_item_versions_item_sha').on(t.itemId, t.contentSha256),
    index('idx_item_versions_item').on(t.itemId, t.createdAt),
    check('item_versions_byte_size_check', sql`${t.byteSize} >= 0`),
  ],
);

/** Chunks of one item version. Mirrored into `knowledge_fts` by triggers (migration 0011). */
export const knowledgeChunks = sqliteTable(
  'knowledge_chunks',
  {
    id: id(),
    tenantId: text('tenant_id').notNull(),
    itemId: text('item_id')
      .notNull()
      .references(() => sourceItems.id, { onDelete: 'cascade' }),
    versionId: text('version_id')
      .notNull()
      .references(() => itemVersions.id, { onDelete: 'cascade' }),
    ordinal: integer('ordinal').notNull(),
    heading: text('heading'),
    text: text('text').notNull(),
    tokenCount: integer('token_count').notNull(),
  },
  (t) => [
    uniqueIndex('uq_knowledge_chunks_version_ordinal').on(t.versionId, t.ordinal),
    index('idx_knowledge_chunks_item').on(t.itemId),
    index('idx_knowledge_chunks_item_ordinal').on(t.itemId, t.ordinal),
    index('idx_knowledge_chunks_tenant').on(t.tenantId),
  ],
);

// ---------------------------------------------------------------- company facts
// Migration 0015. 0012, 0013 and 0014 are reserved and are not tables here.

export const companyFacts = sqliteTable(
  'company_facts',
  {
    id: id(),
    tenantId: text('tenant_id').notNull(),
    company: text('company').$type<FactCompany>().notNull(),
    kind: text('kind').$type<FactKind>().notNull(),
    subject: text('subject').notNull(),
    value: text('value').notNull(),
    source: text('source').notNull(),
    ownerSection: text('owner_section').$type<Section>().notNull(),
    verifiedAt: integer('verified_at'),
    reviewDueAt: integer('review_due_at').notNull(),
    createdAt: integer('created_at').notNull(),
    createdBy: text('created_by')
      .notNull()
      .references(() => users.id),
    updatedAt: integer('updated_at').notNull(),
    updatedBy: text('updated_by')
      .notNull()
      .references(() => users.id),
  },
  (t) => [
    uniqueIndex('uq_company_facts_identity').on(
      t.tenantId,
      t.company,
      t.kind,
      t.subject,
      t.ownerSection,
    ),
    index('idx_company_facts_owner_due').on(t.ownerSection, t.reviewDueAt),
    index('idx_company_facts_tenant').on(t.tenantId),
    index('idx_company_facts_tenant_due').on(t.tenantId, t.reviewDueAt, t.subject),
    check('company_facts_company_check', sql`${t.company} IN ('mantu', 'amaris')`),
    check('company_facts_kind_check', sql`${t.kind} IN ('fact', 'rate_card', 'skill')`),
    check(
      'company_facts_owner_section_check',
      sql`${t.ownerSection} IN ('videos', 'shares', 'bid', 'bid.qualify', 'bid.solution', 'bid.pricing', 'bid.pricing.approve', 'bid.drafting', 'bid.reviews', 'bid.approve', 'winloss', 'knowledge', 'access.admin', 'platform.admin')`,
    ),
  ],
);

export const companyFactRevisions = sqliteTable(
  'company_fact_revisions',
  {
    id: id(),
    factId: text('fact_id')
      .notNull()
      .references(() => companyFacts.id, { onDelete: 'cascade' }),
    previousValue: text('previous_value').notNull(),
    changedBy: text('changed_by')
      .notNull()
      .references(() => users.id),
    changedAt: integer('changed_at').notNull(),
  },
  (t) => [index('idx_company_fact_revisions_fact').on(t.factId, t.changedAt)],
);

export const bids = sqliteTable(
  'bids',
  {
    id: id(),
    tenantId: text('tenant_id').notNull(),
    title: text('title').notNull(),
    company: text('company').$type<FactCompany>().notNull(),
    templateId: text('template_id').notNull(),
    templateVersion: integer('template_version').notNull(),
    rfpItemId: text('rfp_item_id').references(() => sourceItems.id, { onDelete: 'set null' }),
    rfpText: text('rfp_text').notNull(),
    context: text('context').notNull(),
    createdBy: text('created_by')
      .notNull()
      .references(() => users.id),
    createdAt: integer('created_at').notNull(),
    updatedAt: integer('updated_at').notNull(),
  },
  (t) => [
    index('idx_bids_tenant_updated').on(t.tenantId, t.updatedAt),
    check('bids_company_check', sql`${t.company} IN ('mantu', 'amaris')`),
    check('bids_template_check', sql`${t.templateId} = 'proposal-v1' AND ${t.templateVersion} = 1`),
  ],
);

export const bidFields = sqliteTable(
  'bid_fields',
  {
    bidId: text('bid_id')
      .notNull()
      .references(() => bids.id, { onDelete: 'cascade' }),
    fieldId: text('field_id').notNull(),
    status: text('status').$type<'filled' | 'empty'>().notNull(),
    value: text('value').notNull(),
    reason: text('reason'),
    ownerSection: text('owner_section').$type<Section>().notNull(),
    rule: text('rule').$type<FieldRule>().notNull(),
    citation: text('citation', { mode: 'json' }).$type<Citation | null>(),
    validatedBy: text('validated_by').references(() => users.id),
    validatedAt: integer('validated_at'),
  },
  (t) => [
    primaryKey({ columns: [t.bidId, t.fieldId] }),
    index('idx_bid_fields_bid').on(t.bidId),
    check('bid_fields_status_check', sql`${t.status} IN ('filled', 'empty')`),
  ],
);

export const bidShares = sqliteTable(
  'bid_shares',
  {
    id: id(),
    bidId: text('bid_id')
      .notNull()
      .references(() => bids.id, { onDelete: 'cascade' }),
    createdBy: text('created_by')
      .notNull()
      .references(() => users.id),
    createdAt: integer('created_at').notNull(),
  },
  (t) => [index('idx_bid_shares_bid').on(t.bidId)],
);

/** A picture or a video placed in the answers. Migration 0017. */
export const bidAssets = sqliteTable(
  'bid_assets',
  {
    id: id(),
    bidId: text('bid_id')
      .notNull()
      .references(() => bids.id, { onDelete: 'cascade' }),
    kind: text('kind').$type<'image' | 'video'>().notNull(),
    name: text('name').notNull(),
    mediaType: text('media_type').notNull(),
    byteSize: integer('byte_size').notNull(),
    createdBy: text('created_by')
      .notNull()
      .references(() => users.id),
    createdAt: integer('created_at').notNull(),
  },
  (t) => [
    index('idx_bid_assets_bid').on(t.bidId),
    check('bid_assets_kind_check', sql`${t.kind} IN ('image', 'video')`),
    check(
      'bid_assets_media_type_check',
      sql`${t.mediaType} IN ('image/png', 'image/jpeg', 'video/mp4')`,
    ),
    check('bid_assets_byte_size_check', sql`${t.byteSize} > 0 AND ${t.byteSize} <= 8388608`),
  ],
);

/** Set when someone has reviewed the written answer. Migration 0017. */
export const bidReviews = sqliteTable('bid_reviews', {
  bidId: text('bid_id')
    .primaryKey()
    .references(() => bids.id, { onDelete: 'cascade' }),
  reviewedBy: text('reviewed_by')
    .notNull()
    .references(() => users.id),
  reviewedAt: integer('reviewed_at').notNull(),
});

/**
 * Who opened a landing page after Accept. Append-only.
 * Not screening watch history and not `viewer_consents`. Migration 0018.
 */
export const landingOpens = sqliteTable(
  'landing_opens',
  {
    id: id(),
    pageId: text('page_id').notNull(),
    visitorLabel: text('visitor_label').notNull(),
    openedAt: integer('opened_at').notNull(),
  },
  (t) => [
    index('idx_landing_opens_page').on(t.pageId, t.openedAt),
    index('idx_landing_opens_opened_at_id').on(t.openedAt, t.id),
    check('landing_opens_page_id_check', sql`length(${t.pageId}) BETWEEN 1 AND 64`),
    check('landing_opens_label_check', sql`length(${t.visitorLabel}) BETWEEN 1 AND 80`),
    check('landing_opens_opened_at_check', sql`${t.openedAt} > 0`),
  ],
);

/**
 * A landing page shared as one document link. Migration 0019.
 * The raw token is not stored. Download and watermark start off.
 */
export const landingDocShares = sqliteTable(
  'landing_doc_shares',
  {
    id: id(),
    pageId: text('page_id').notNull(),
    createdBy: text('created_by')
      .notNull()
      .references(() => users.id),
    tokenHash: text('token_hash').notNull(),
    tokenEnc: text('token_enc').notNull(),
    expiresAt: integer('expires_at').notNull(),
    passwordHash: text('password_hash'),
    downloadAllowed: integer('download_allowed', { mode: 'boolean' }).notNull().default(false),
    watermarkEnabled: integer('watermark_enabled', { mode: 'boolean' }).notNull().default(false),
    film: text('film'),
    anonymized: integer('anonymized', { mode: 'boolean' }).notNull().default(false),
    revokedAt: integer('revoked_at'),
    createdAt: integer('created_at').notNull(),
  },
  (t) => [
    uniqueIndex('landing_doc_shares_token_hash').on(t.tokenHash),
    index('idx_landing_doc_shares_page').on(t.pageId, t.createdAt),
  ],
);

export const landingDocRecipients = sqliteTable(
  'landing_doc_recipients',
  {
    shareId: text('share_id')
      .notNull()
      .references(() => landingDocShares.id, { onDelete: 'cascade' }),
    email: text('email').notNull(),
  },
  (t) => [primaryKey({ columns: [t.shareId, t.email] })],
);

export const landingDocOpens = sqliteTable(
  'landing_doc_opens',
  {
    id: id(),
    shareId: text('share_id')
      .notNull()
      .references(() => landingDocShares.id, { onDelete: 'cascade' }),
    email: text('email').notNull(),
    forwarded: integer('forwarded', { mode: 'boolean' }).notNull().default(false),
    createdAt: integer('created_at').notNull(),
  },
  (t) => [
    uniqueIndex('landing_doc_opens_share_email').on(t.shareId, t.email),
    index('idx_landing_doc_opens_share_created').on(t.shareId, t.createdAt, t.email),
  ],
);

export const landingDocCodes = sqliteTable(
  'landing_doc_codes',
  {
    id: id(),
    shareId: text('share_id')
      .notNull()
      .references(() => landingDocShares.id, { onDelete: 'cascade' }),
    email: text('email').notNull(),
    codeHash: text('code_hash').notNull(),
    attempts: integer('attempts').notNull().default(0),
    expiresAt: integer('expires_at').notNull(),
    consumedAt: integer('consumed_at'),
    createdAt: integer('created_at').notNull(),
  },
  (t) => [index('idx_landing_doc_codes_share').on(t.shareId, t.email, t.createdAt)],
);

export const landingDocSessions = sqliteTable(
  'landing_doc_sessions',
  {
    id: id(),
    shareId: text('share_id')
      .notNull()
      .references(() => landingDocShares.id, { onDelete: 'cascade' }),
    email: text('email').notNull(),
    tokenHash: text('token_hash').notNull(),
    passwordOk: integer('password_ok', { mode: 'boolean' }).notNull().default(false),
    passwordAttempts: integer('password_attempts').notNull().default(0),
    expiresAt: integer('expires_at').notNull(),
    createdAt: integer('created_at').notNull(),
  },
  (t) => [
    uniqueIndex('landing_doc_sessions_token_hash').on(t.tokenHash),
    index('idx_landing_doc_sessions_share').on(t.shareId),
  ],
);

/**
 * Personalized landing pages generated for a customer/recipient. Migration 0021.
 */
export const personalizedLandings = sqliteTable(
  'personalized_landings',
  {
    id: id(),
    slug: text('slug').notNull(),
    customer: text('customer').$type<FactCompany>().notNull(),
    recipientCompany: text('recipient_company').notNull().default(''),
    title: text('title').notNull(),
    status: text('status', { enum: ['draft', 'published', 'archived'] })
      .notNull()
      .default('draft'),
    archetype: text('archetype').notNull().default('cinematic-screening'),
    anonymized: integer('anonymized', { mode: 'boolean' }).notNull().default(false),
    specJson: text('spec_json', { mode: 'json' }).$type<Record<string, unknown>>().notNull(),
    packJson: text('pack_json', { mode: 'json' }).$type<Record<string, unknown>>().notNull(),
    qualityJson: text('quality_json', { mode: 'json' }).$type<Record<string, unknown>>().notNull(),
    sourcesJson: text('sources_json', { mode: 'json' })
      .$type<unknown[]>()
      .notNull()
      .default(jsonDefault('[]')),
    engine: text('engine').notNull().default('deterministic'),
    createdBy: text('created_by')
      .notNull()
      .references(() => users.id),
    createdAt: integer('created_at').notNull(),
    updatedAt: integer('updated_at').notNull(),
    publishedAt: integer('published_at'),
  },
  (t) => [
    uniqueIndex('uq_personalized_landings_slug').on(t.slug),
    index('idx_personalized_landings_updated').on(t.updatedAt),
    index('idx_personalized_landings_status_slug').on(t.status, t.slug),
    index('idx_personalized_landings_customer_status_updated').on(
      t.customer,
      t.status,
      t.updatedAt,
      t.id,
    ),
    index('idx_personalized_landings_status_updated').on(t.status, t.updatedAt, t.id),
    index('idx_personalized_landings_customer_updated').on(t.customer, t.updatedAt, t.id),
    check('personalized_landings_customer_check', sql`${t.customer} IN ('amaris', 'mantu')`),
    check(
      'personalized_landings_status_check',
      sql`${t.status} IN ('draft', 'published', 'archived')`,
    ),
    check('personalized_landings_anonymized_check', sql`${t.anonymized} IN (0, 1)`),
  ],
);

/**
 * Vision videos attached to a personalized landing page. Migration 0021.
 */
export const personalizedLandingVideos = sqliteTable(
  'personalized_landing_videos',
  {
    landingId: text('landing_id')
      .notNull()
      .references(() => personalizedLandings.id, { onDelete: 'cascade' }),
    videoId: text('video_id')
      .notNull()
      .references(() => videos.id, { onDelete: 'cascade' }),
    position: integer('position').notNull().default(0),
    caption: text('caption'),
    featured: integer('featured', { mode: 'boolean' }).notNull().default(false),
  },
  (t) => [
    primaryKey({ columns: [t.landingId, t.videoId] }),
    index('idx_personalized_landing_videos_video').on(t.videoId),
    check('personalized_landing_videos_featured_check', sql`${t.featured} IN (0, 1)`),
  ],
);

// ---------------------------------------------------------------- documents (heavy file shares)

export const documents = sqliteTable(
  'documents',
  {
    id: id(),
    createdBy: text('created_by')
      .notNull()
      .references(() => users.id),
    title: text('title').notNull(),
    filename: text('filename').notNull(),
    contentType: text('content_type').notNull(),
    sizeBytes: integer('size_bytes').notNull(),
    r2Key: text('r2_key').notNull(),
    r2UploadId: text('r2_upload_id'),
    partSize: integer('part_size').notNull(),
    parts: text('parts', { mode: 'json' }).$type<UploadPart[]>(),
    status: text('status', { enum: ['uploading', 'ready', 'aborted'] }).notNull(),
    accessMode: text('access_mode', { enum: ['email', 'public'] })
      .notNull()
      .default('email'),
    expiresAt: integer('expires_at'),
    message: text('message'),
    claimedAt: integer('claimed_at'),
    createdAt: integer('created_at').notNull(),
    completedAt: integer('completed_at'),
    deletedAt: integer('deleted_at'),
  },
  (t) => [
    index('idx_documents_owner_created').on(t.createdBy, t.createdAt),
    check('documents_status_check', sql`${t.status} IN ('uploading', 'ready', 'aborted')`),
    check('documents_access_mode_check', sql`${t.accessMode} IN ('email', 'public')`),
  ],
);

export const documentShares = sqliteTable(
  'document_shares',
  {
    id: id(),
    documentId: text('document_id')
      .notNull()
      .references(() => documents.id, { onDelete: 'cascade' }),
    createdBy: text('created_by')
      .notNull()
      .references(() => users.id),
    tokenHash: text('token_hash').notNull().unique(),
    tokenEnc: text('token_enc').notNull(),
    accessMode: text('access_mode', { enum: ['email', 'public'] })
      .notNull()
      .default('email'),
    title: text('title'),
    expiresAt: integer('expires_at'),
    revokedAt: integer('revoked_at'),
    message: text('message'),
    createdAt: integer('created_at').notNull(),
  },
  (t) => [
    uniqueIndex('document_shares_document_id').on(t.documentId),
    index('idx_document_shares_owner_created').on(t.createdBy, t.createdAt),
    check('document_shares_access_mode_check', sql`${t.accessMode} IN ('email', 'public')`),
  ],
);

/** Ordered files attached to one document share link. Migration 0031. */
export const documentShareItems = sqliteTable(
  'document_share_items',
  {
    shareId: text('share_id')
      .notNull()
      .references(() => documentShares.id, { onDelete: 'cascade' }),
    documentId: text('document_id')
      .notNull()
      .references(() => documents.id, { onDelete: 'cascade' }),
    position: integer('position').notNull().default(0),
  },
  (t) => [
    primaryKey({ columns: [t.shareId, t.documentId] }),
    uniqueIndex('uq_document_share_items_document').on(t.documentId),
    index('idx_document_share_items_share_position').on(t.shareId, t.position),
  ],
);

export const documentViewers = sqliteTable(
  'document_viewers',
  {
    id: id(),
    shareId: text('share_id')
      .notNull()
      .references(() => documentShares.id, { onDelete: 'cascade' }),
    email: text('email').notNull(),
    domain: text('domain').notNull(),
    firstVerifiedAt: integer('first_verified_at').notNull(),
    lastSeenAt: integer('last_seen_at').notNull(),
  },
  (t) => [uniqueIndex('uq_document_viewers_share_email').on(t.shareId, t.email)],
);

export const documentViewerSessions = sqliteTable(
  'document_viewer_sessions',
  {
    idHash: text('id_hash').primaryKey(),
    viewerId: text('viewer_id')
      .notNull()
      .references(() => documentViewers.id, { onDelete: 'cascade' }),
    shareId: text('share_id')
      .notNull()
      .references(() => documentShares.id, { onDelete: 'cascade' }),
    expiresAt: integer('expires_at').notNull(),
    createdAt: integer('created_at').notNull(),
  },
  (t) => [index('idx_document_viewer_sessions_share').on(t.shareId, t.expiresAt)],
);

export const documentOtpChallenges = sqliteTable(
  'document_otp_challenges',
  {
    id: id(),
    purpose: text('purpose', { enum: OTP_PURPOSES }).notNull(),
    email: text('email').notNull(),
    shareId: text('share_id').references(() => documentShares.id, { onDelete: 'cascade' }),
    codeHash: text('code_hash').notNull(),
    attempts: integer('attempts').notNull().default(0),
    expiresAt: integer('expires_at').notNull(),
    consumedAt: integer('consumed_at'),
    createdAt: integer('created_at').notNull(),
  },
  (t) => [index('idx_document_otp_share').on(t.shareId, t.email, t.createdAt)],
);
