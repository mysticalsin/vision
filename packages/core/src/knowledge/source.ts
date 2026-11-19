/**
 * The knowledge port. Upload implements it now. MCP and Microsoft Graph will implement the same
 * shape later: every item crosses `feedKnowledge`, which refuses provenance the store must not keep.
 */

import type { DataSource } from '../connections/permissions.js';
import type { RightsFacts } from '../rooms.js';
import type { OcrFacts } from './ocr.js';

export const KNOWLEDGE_ADAPTERS = ['upload', 'mcp', 'graph'] as const;
export type KnowledgeAdapter = (typeof KNOWLEDGE_ADAPTERS)[number];

export const KNOWLEDGE_KINDS = [
  'proposal',
  'success_story',
  'rfp',
  'company_fact',
  'crm_record',
  'other',
] as const;
export type KnowledgeKind = (typeof KNOWLEDGE_KINDS)[number];

/** Narrowest audience first. `confidential` and `internal` stay with the owner and an Admin. */
export const CONFIDENTIALITY = ['confidential', 'internal', 'named_client', 'external'] as const;
export type Confidentiality = (typeof CONFIDENTIALITY)[number];

export const CONFIDENTIALITY_LABEL: Record<Confidentiality, string> = {
  confidential: 'Confidential, only you and Admin',
  internal: 'Internal, only you and Admin',
  named_client: 'Named client, shared in Knowledge',
  external: 'External, shared in Knowledge',
};

/** Visible only to the owner and an actual Admin. */
export function isOwnerOnlyConfidentiality(value: string): boolean {
  return value === 'internal' || value === 'confidential';
}

/** Uploads have no remote tenant. */
export const UPLOAD_TENANT_ID = 'local';
/** The one upload source inside that tenant. */
export const UPLOAD_SOURCE_ID = 'upload';

export interface UploadLocator {
  adapter: 'upload';
  filename: string;
  mediaType: string;
  byteSize: number;
  /** Set when the stored text came from OCR and was shown before it was saved. */
  ocr?: OcrFacts;
}

export interface McpLocator {
  adapter: 'mcp';
  connectionId: string;
  resourceUri: string;
}

export interface GraphLocator {
  adapter: 'graph';
  driveId: string;
  itemId: string;
}

export type KnowledgeLocator = UploadLocator | McpLocator | GraphLocator;

export interface Provenance {
  adapter: KnowledgeAdapter;
  /** `local` for an upload. */
  tenantId: string;
  sourceId: string;
  locator: KnowledgeLocator;
  title: string;
  webUrl: string | null;
  author: string | null;
  /** Epoch ms reported by the source, when it reports one. */
  sourceModifiedAt: number | null;
  /** Epoch ms when these bytes were retrieved. */
  retrievedAt: number;
  retrievedBy: string;
  contentSha256: string;
  rights: RightsFacts;
  confidentiality: Confidentiality;
  region: string | null;
}

/** The row a store keeps after a source has fed an item. */
export interface ItemRef {
  tenantId: string;
  sourceId: string;
  itemId: string;
  versionId: string;
  contentSha256: string;
}

/** What a source hands the store, after the port has checked provenance. */
export interface KnowledgeItem {
  provenance: Provenance;
  text: string;
  kind: KnowledgeKind;
  /** A `DATA_SOURCES` label. */
  label: DataSource;
  client: string | null;
  sector: string | null;
  year: number | null;
}

/**
 * One source of knowledge. An adapter is this identity plus the bytes and text it retrieved.
 * The store never sees an item that did not pass `feedKnowledge` for that source.
 */
export interface KnowledgeSource {
  readonly adapter: KnowledgeAdapter;
  readonly tenantId: string;
  readonly sourceId: string;
}

export function uploadKnowledgeSource(): KnowledgeSource {
  return { adapter: 'upload', tenantId: UPLOAD_TENANT_ID, sourceId: UPLOAD_SOURCE_ID };
}

export { feedKnowledge } from './provenance.js';
