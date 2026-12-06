/**
 * Value sets for text columns. SQLite has no enum type, so these are TypeScript-only
 * (Drizzle `enum` option); they stay portable to Postgres text columns later.
 */
import type { TaxonomyKind, ViewerEventType } from '@vision/core';

export const OTP_PURPOSES = ['staff', 'viewer', 'admin_link'] as const;
export type OtpPurpose = (typeof OTP_PURPOSES)[number];

/** 'deleted' is a tombstone: the row stays (so screenings can say "no longer available"), metadata is purged. */
export const VIDEO_STATUSES = [
  'processing',
  'needs_review',
  'published',
  'archived',
  'deleted',
] as const;
export type VideoStatus = (typeof VIDEO_STATUSES)[number];

export const VIDEO_SECTIONS = ['customers', 'anonymised'] as const;
export type VideoSection = (typeof VIDEO_SECTIONS)[number];

export const VERSION_STATUSES = [
  'uploading',
  'processing',
  'needs_review',
  'ready',
  'failed',
] as const;
export type VersionStatus = (typeof VERSION_STATUSES)[number];

export const TAXONOMY_KINDS = [
  'service_line',
  'offer',
  'use_case',
] as const satisfies readonly TaxonomyKind[];

/** Where a customer-name detection came from (spec §6 step 7: speech or screen). */
export const DETECTION_SOURCES = ['speech', 'screen'] as const;
export type DetectionSource = (typeof DETECTION_SOURCES)[number];

export const DETECTION_STATUSES = ['pending', 'confirmed', 'dismissed'] as const;
export type DetectionStatus = (typeof DETECTION_STATUSES)[number];

export const CHUNK_KINDS = ['transcript', 'ocr', 'summary'] as const;
export type ChunkKind = (typeof CHUNK_KINDS)[number];

/** `video` = final cut of a video version; `source` = admin-only raw/source file. */
export const UPLOAD_KINDS = ['video', 'source'] as const;
export type UploadKind = (typeof UPLOAD_KINDS)[number];

/** `forward` = first verified by someone who was not on the recipient list. */
export const VIEWER_ORIGINS = ['invited', 'forward'] as const;
export type ViewerOrigin = (typeof VIEWER_ORIGINS)[number];

export const ACTOR_TYPES = ['user', 'viewer', 'system'] as const;
export type ActorType = (typeof ACTOR_TYPES)[number];

export const VIEW_EVENT_TYPES = [
  'open',
  'play',
  'progress',
  'complete',
] as const satisfies readonly ViewerEventType[];

/** JSON column payloads. */
export interface TranscriptSegment {
  startMs: number;
  endMs: number;
  text: string;
}
export interface OcrItem {
  atMs: number;
  text: string;
  frameKey?: string;
  confidence?: number;
}
export interface Chapter {
  startMs: number;
  title: string;
}
export interface AnalysisSuggestions {
  title?: string;
  description?: string;
  serviceLine?: string;
  offer?: string;
  useCases?: string[];
  language?: string;
  triage?: import('@vision/core').AnalysisTriage;
}
export interface UploadPart {
  partNumber: number;
  etag: string;
  size: number;
}
