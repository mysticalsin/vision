/**
 * Provenance checks for the knowledge port. A missing source, locator, retrieval time or content
 * hash is refused here, before a store or an object key exists. Messages name the gap, never the value.
 */

import { DATA_SOURCES, type DataSource } from '../connections/permissions.js';
import { AppError } from '../errors.js';
import { OCR_LANGUAGE_SET } from './ocr-languages.js';
import { ocrFacts, type OcrEngineId, type OcrFacts, type OcrPageFact } from './ocr.js';
import { RIGHTS_AUDIENCES, RIGHTS_CHANNELS, RIGHTS_STATUSES, type RightsFacts } from '../rooms.js';
import type {
  Confidentiality,
  GraphLocator,
  KnowledgeAdapter,
  KnowledgeItem,
  KnowledgeKind,
  KnowledgeLocator,
  KnowledgeSource,
  McpLocator,
  Provenance,
  UploadLocator,
} from './source.js';

// Same lists as source.ts. Duplicated here so this module does not import that one at runtime:
// source.ts re-exports `feedKnowledge`, and a value import the other way would run before the lists exist.
const SHA256 = /^[a-f0-9]{64}$/;
const ADAPTERS: ReadonlySet<string> = new Set(['upload', 'mcp', 'graph']);
const CONF: ReadonlySet<string> = new Set(['internal', 'named_client', 'external']);
const KINDS: ReadonlySet<string> = new Set([
  'proposal',
  'success_story',
  'rfp',
  'company_fact',
  'crm_record',
  'other',
]);
const LABELS: ReadonlySet<string> = new Set(DATA_SOURCES);
const STATUSES: ReadonlySet<string> = new Set(RIGHTS_STATUSES);
const AUDIENCES: ReadonlySet<string> = new Set(RIGHTS_AUDIENCES);
const CHANNELS: ReadonlySet<string> = new Set(RIGHTS_CHANNELS);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function nonEmpty(value: unknown, max: number): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (trimmed === '' || trimmed.length > max) return null;
  return trimmed;
}

function readAdapter(value: unknown): KnowledgeAdapter {
  if (typeof value !== 'string' || !ADAPTERS.has(value)) {
    throw new AppError('validation', 'Provenance needs a locator');
  }
  return value as KnowledgeAdapter;
}

function isConfidence(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= 100;
}

/** Absent OCR is fine. A present but unusable OCR block rejects the whole locator. */
function readOcr(value: unknown): OcrFacts | null | undefined {
  if (value === undefined) return undefined;
  if (!isRecord(value) || value.derived !== true) return null;
  if (value.confidence !== null && !isConfidence(value.confidence)) return null;
  if (typeof value.corrected !== 'boolean') return null;
  if (!Array.isArray(value.pages) || value.pages.length > 200) return null;
  const pages: OcrPageFact[] = [];
  for (const entry of value.pages) {
    const page = readOcrPage(entry);
    if (!page) return null;
    pages.push(page);
  }
  const script = readOptionalName(value.script, 40);
  const language = readOptionalLanguage(value.language);
  if (script === undefined || language === undefined) return null;
  const glmOnly = pages.length > 0 && pages.every((page) => page.engine === 'glm');
  const confidence = value.confidence === null && glmOnly ? null : value.confidence;
  if (confidence !== null && !isConfidence(confidence)) return null;
  if (!glmOnly && !isConfidence(confidence)) return null;
  return ocrFacts(confidence, pages, value.corrected, {
    language,
    script,
    undetected: value.detected === false,
  });
}

function readEngine(value: unknown): OcrEngineId | null | undefined {
  if (value === undefined) return null;
  if (value === 'tesseract' || value === 'glm') return value;
  return undefined;
}

function readOcrPage(entry: unknown): OcrPageFact | null {
  if (!isRecord(entry)) return null;
  if (
    typeof entry.page !== 'number' ||
    !Number.isInteger(entry.page) ||
    entry.page < 1 ||
    entry.page > 200
  ) {
    return null;
  }
  const engine = readEngine(entry.engine);
  if (engine === undefined) return null;
  const script = readOptionalName(entry.script, 40);
  const language = readOptionalLanguage(entry.language);
  if (script === undefined || language === undefined) return null;
  if (engine === 'glm') {
    if (entry.confidence !== undefined) return null;
    if (
      typeof entry.repeatLoops !== 'number' ||
      !Number.isInteger(entry.repeatLoops) ||
      entry.repeatLoops < 0
    ) {
      return null;
    }
    if (typeof entry.invented !== 'boolean') return null;
    if (
      entry.meanLogprob !== undefined &&
      entry.meanLogprob !== null &&
      typeof entry.meanLogprob !== 'number'
    ) {
      return null;
    }
    const page: OcrPageFact = {
      page: entry.page,
      engine: 'glm',
      repeatLoops: entry.repeatLoops,
      invented: entry.invented,
      meanLogprob: typeof entry.meanLogprob === 'number' ? entry.meanLogprob : null,
    };
    if (script !== null) page.script = script;
    if (language !== null) page.language = language;
    return page;
  }
  if (!isConfidence(entry.confidence)) return null;
  const page: OcrPageFact = { page: entry.page, confidence: entry.confidence };
  if (engine === 'tesseract') page.engine = 'tesseract';
  if (script !== null) page.script = script;
  if (language !== null) page.language = language;
  return page;
}

/** Null when absent or blank. Undefined when the value is not a usable name. */
function readOptionalName(value: unknown, max: number): string | null | undefined {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  if (trimmed === '') return null;
  if (trimmed.length > max || !/^[\p{L}\p{N}_]+$/u.test(trimmed)) return undefined;
  return trimmed;
}

function readOptionalLanguage(value: unknown): string | null | undefined {
  const name = readOptionalName(value, 16);
  if (name === null || name === undefined) return name;
  return OCR_LANGUAGE_SET.has(name) ? name : undefined;
}

function readUploadLocator(value: Record<string, unknown>): UploadLocator | null {
  const filename = nonEmpty(value.filename, 300);
  const mediaType = nonEmpty(value.mediaType, 200);
  const byteSize = value.byteSize;
  if (
    filename === null ||
    mediaType === null ||
    typeof byteSize !== 'number' ||
    !Number.isInteger(byteSize) ||
    byteSize < 0
  ) {
    return null;
  }
  const ocr = readOcr(value.ocr);
  if (ocr === null) return null;
  const locator: UploadLocator = { adapter: 'upload', filename, mediaType, byteSize };
  if (ocr !== undefined) locator.ocr = ocr;
  return locator;
}

function readMcpLocator(value: Record<string, unknown>): McpLocator | null {
  const connectionId = nonEmpty(value.connectionId, 200);
  const resourceUri = nonEmpty(value.resourceUri, 2000);
  if (connectionId === null || resourceUri === null) return null;
  return { adapter: 'mcp', connectionId, resourceUri };
}

function readGraphLocator(value: Record<string, unknown>): GraphLocator | null {
  const driveId = nonEmpty(value.driveId, 200);
  const itemId = nonEmpty(value.itemId, 200);
  if (driveId === null || itemId === null) return null;
  return { adapter: 'graph', driveId, itemId };
}

/** A locator that matches `adapter` and carries the fields that adapter needs. Otherwise null. */
function readLocator(value: unknown, adapter: KnowledgeAdapter): KnowledgeLocator | null {
  if (!isRecord(value) || value.adapter !== adapter) return null;
  if (adapter === 'upload') return readUploadLocator(value);
  if (adapter === 'mcp') return readMcpLocator(value);
  return readGraphLocator(value);
}

function readRights(value: unknown): RightsFacts | null {
  if (!isRecord(value)) return null;
  if (typeof value.status !== 'string' || !STATUSES.has(value.status)) return null;
  if (
    value.audience !== null &&
    (typeof value.audience !== 'string' || !AUDIENCES.has(value.audience))
  ) {
    return null;
  }
  if (
    !Array.isArray(value.channels) ||
    value.channels.some((c) => typeof c !== 'string' || !CHANNELS.has(c))
  ) {
    return null;
  }
  if (
    value.expiresAt !== null &&
    (typeof value.expiresAt !== 'number' || !Number.isFinite(value.expiresAt))
  ) {
    return null;
  }
  if (
    value.reviewDueAt !== null &&
    (typeof value.reviewDueAt !== 'number' || !Number.isFinite(value.reviewDueAt))
  ) {
    return null;
  }
  return {
    status: value.status as RightsFacts['status'],
    audience: value.audience as RightsFacts['audience'],
    channels: value.channels as RightsFacts['channels'],
    expiresAt: value.expiresAt as number | null,
    reviewDueAt: value.reviewDueAt as number | null,
  };
}

function readOptionalUrl(value: unknown): string | null {
  if (value === null || value === undefined || value === '') return null;
  if (typeof value !== 'string' || value.length > 2000) return null;
  try {
    const url = new URL(value);
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;
    return url.toString();
  } catch {
    return null;
  }
}

/**
 * Returns the provenance the store may keep. Throws `AppError('validation')` when `sourceId`, the
 * locator, `retrievedAt` or the content hash is missing or not usable. The message does not quote the input.
 */
export function validateProvenance(input: unknown): Provenance {
  if (!isRecord(input)) throw new AppError('validation', 'Provenance is required');

  if (typeof input.sourceId !== 'string' || input.sourceId.trim() === '') {
    throw new AppError('validation', 'Provenance needs a source');
  }
  const adapter = readAdapter(input.adapter);
  const locator = readLocator(input.locator, adapter);
  if (locator === null) throw new AppError('validation', 'Provenance needs a locator');

  if (typeof input.retrievedAt !== 'number' || !Number.isFinite(input.retrievedAt)) {
    throw new AppError('validation', 'Provenance needs a retrieval time');
  }
  if (typeof input.contentSha256 !== 'string' || !SHA256.test(input.contentSha256)) {
    throw new AppError('validation', 'Provenance needs a content hash');
  }

  const tenantId = nonEmpty(input.tenantId, 64);
  if (tenantId === null) throw new AppError('validation', 'Provenance needs a source');
  const title = nonEmpty(input.title, 300);
  if (title === null) throw new AppError('validation', 'Provenance needs a title');
  const retrievedBy = nonEmpty(input.retrievedBy, 64);
  if (retrievedBy === null) throw new AppError('validation', 'Provenance needs a retrieval time');

  if (typeof input.confidentiality !== 'string' || !CONF.has(input.confidentiality)) {
    throw new AppError('validation', 'That confidentiality is not available');
  }
  const rights = readRights(input.rights);
  if (rights === null) throw new AppError('validation', 'Provenance needs rights');

  const webUrl = input.webUrl === undefined ? null : readOptionalUrl(input.webUrl);
  if (
    input.webUrl !== null &&
    input.webUrl !== undefined &&
    input.webUrl !== '' &&
    webUrl === null
  ) {
    throw new AppError('validation', 'That address is not available');
  }
  const author =
    input.author === null || input.author === undefined ? null : nonEmpty(input.author, 200);
  if (
    input.author !== null &&
    input.author !== undefined &&
    input.author !== '' &&
    author === null
  ) {
    throw new AppError('validation', 'That field is too long');
  }
  let sourceModifiedAt: number | null = null;
  if (input.sourceModifiedAt !== null && input.sourceModifiedAt !== undefined) {
    if (typeof input.sourceModifiedAt !== 'number' || !Number.isFinite(input.sourceModifiedAt)) {
      throw new AppError('validation', 'Provenance needs a retrieval time');
    }
    sourceModifiedAt = input.sourceModifiedAt;
  }
  const region =
    input.region === null || input.region === undefined || input.region === ''
      ? null
      : nonEmpty(input.region, 80);
  if (
    input.region !== null &&
    input.region !== undefined &&
    input.region !== '' &&
    region === null
  ) {
    throw new AppError('validation', 'That field is too long');
  }

  const confidentiality = input.confidentiality as Confidentiality;
  return {
    adapter,
    tenantId,
    sourceId: input.sourceId.trim(),
    locator,
    title,
    webUrl,
    author,
    sourceModifiedAt,
    retrievedAt: input.retrievedAt,
    retrievedBy,
    contentSha256: input.contentSha256,
    rights,
    confidentiality,
    region,
  };
}

function readKind(value: unknown): KnowledgeKind {
  if (typeof value !== 'string' || !KINDS.has(value)) {
    throw new AppError('validation', 'That kind is not available');
  }
  return value as KnowledgeKind;
}

function readLabel(value: unknown): DataSource {
  if (typeof value !== 'string' || !LABELS.has(value)) {
    throw new AppError('validation', 'That label is not available');
  }
  return value as DataSource;
}

function readOptionalText(value: unknown, max: number): string | null {
  if (value === null || value === undefined || value === '') return null;
  if (typeof value !== 'string') throw new AppError('validation', 'That field must be text');
  const trimmed = value.trim();
  if (trimmed === '') return null;
  if (trimmed.length > max) throw new AppError('validation', 'That field is too long');
  return trimmed;
}

function readYear(value: unknown): number | null {
  if (value === null || value === undefined || value === '') return null;
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 1900 || value > 2100) {
    throw new AppError('validation', 'That year is not available');
  }
  return value;
}

/**
 * The port boundary. The item's provenance must name `source` and pass `validateProvenance`.
 * The error text never includes the submitted values.
 */
export function feedKnowledge(source: KnowledgeSource, input: unknown): KnowledgeItem {
  if (!isRecord(input)) throw new AppError('validation', 'An item is required');
  const provenance = validateProvenance(input.provenance);
  if (
    provenance.adapter !== source.adapter ||
    provenance.tenantId !== source.tenantId ||
    provenance.sourceId !== source.sourceId
  ) {
    throw new AppError('validation', 'Provenance does not match the source');
  }
  if (typeof input.text !== 'string')
    throw new AppError('validation', 'Extracted text is required');
  return {
    provenance,
    text: input.text,
    kind: readKind(input.kind),
    label: readLabel(input.label),
    client: readOptionalText(input.client, 200),
    sector: readOptionalText(input.sector, 200),
    year: readYear(input.year),
  };
}
