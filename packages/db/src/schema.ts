import { sql } from 'drizzle-orm';
import {
  type AnySQLiteColumn,
  index,
  integer,
  primaryKey,
  real,
  sqliteTable,
  text,
  uniqueIndex,
} from 'drizzle-orm/sqlite-core';
import {
  BRIEF_STATUSES,
  QUESTION_STATUSES,
  type Assumptions,
  RIGHTS_AUDIENCES,
  RIGHTS_STATUSES,
  type RightsChannel,
  type Role,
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
 * `search_fts` (FTS5) is deliberately NOT declared here; see migrations/0002_fts.sql.
 */

const id = () => text('id').primaryKey();
// nosemgrep: vision-sql-raw-non-literal -- column defaults are written in this file ('[]', '{}'); DDL cannot bind parameters.
const jsonDefault = (literal: string) => sql.raw(`'${literal}'`);

// ---------------------------------------------------------------- identity

export const users = sqliteTable('users', {
  id: id(),
  email: text('email').notNull().unique(),
  name: text('name'),
  role: text('role').$type<Role>().notNull().default('member'),
  createdAt: integer('created_at').notNull(),
  lastLoginAt: integer('last_login_at'),
  disabledAt: integer('disabled_at'),
});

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
  },
  (t) => [
    index('idx_videos_status_published_at').on(t.status, t.publishedAt),
    index('idx_videos_section_status_published_at').on(t.section, t.status, t.publishedAt),
    index('idx_videos_service_line_id').on(t.serviceLineId),
    index('idx_videos_offer_id').on(t.offerId),
    index('idx_videos_owner_user_id').on(t.ownerUserId),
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
    completedAt: integer('completed_at'),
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
    /** Exact viewer domains (JSON array); null = anyone with the link. Invited recipients are always let in. */
    domainLock: text('domain_lock', { mode: 'json' }).$type<string[]>(),
    createdAt: integer('created_at').notNull(),
  },
  (t) => [index('idx_shares_created_by_created_at').on(t.createdBy, t.createdAt)],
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
  (t) => [uniqueIndex('uq_viewers_share_email').on(t.shareId, t.email)],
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
  ],
);

/** One champion brief per screening (see `@vision/core` brief.ts). `revision` guards concurrent edits. */
export const shareBriefs = sqliteTable('share_briefs', {
  shareId: text('share_id')
    .primaryKey()
    .references(() => shares.id, { onDelete: 'cascade' }),
  templateId: text('template_id').notNull(),
  templateVersion: integer('template_version').notNull(),
  assumptions: text('assumptions', { mode: 'json' })
    .$type<Assumptions>()
    .notNull()
    .default(jsonDefault('{}')),
  problem: text('problem'),
  impact: text('impact'),
  nextStep: text('next_step'),
  status: text('status', { enum: BRIEF_STATUSES }).notNull().default('draft'),
  revision: integer('revision').notNull().default(1),
  createdBy: text('created_by').references(() => users.id, { onDelete: 'set null' }),
  createdAt: integer('created_at').notNull(),
  updatedAt: integer('updated_at').notNull(),
  updatedByUser: text('updated_by_user').references(() => users.id, { onDelete: 'set null' }),
  updatedByViewer: text('updated_by_viewer').references(() => viewers.id, {
    onDelete: 'set null',
  }),
  releasedAt: integer('released_at'),
  releasedBy: text('released_by').references(() => users.id, { onDelete: 'set null' }),
  /** The text exactly as released; later rights or template changes do not rewrite it. */
  releasedText: text('released_text'),
});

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
  (t) => [index('idx_viewer_consents_viewer_id_decided_at').on(t.viewerId, t.decidedAt)],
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
  (t) => [index('idx_notifications_user_id_read_at').on(t.userId, t.readAt, t.createdAt)],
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
  (t) => [index('idx_dev_outbox_created_at').on(t.createdAt)],
);
