/**
 * Spotlight Ref, the tool `spotlight_ref` on the BidStack MCP server.
 * The request is a query, plus optional industry, tags, and limit.
 * The response is a list of references. `documentUrl` is a document, not a film.
 * This file does not choose a host or a token, and it does not call fetch.
 */

const QUERY_MAX = 2000;
const INDUSTRY_MAX = 100;
const TAG_MAX = 50;
const TAG_COUNT_MAX = 10;
const LIMIT_MAX = 25;

/** The only tool this pipeline calls. */
export const SPOTLIGHT_REF_TOOL = 'spotlight_ref';

/** A saved connection named Spotlight Ref or Spotlight Rev. */
export const SPOTLIGHT_CONNECTION_NAME = /spotlight\s*(ref|rev)\b/i;

export interface SpotlightRefArgs {
  query: string;
  industry?: string;
  tags?: string[];
  limit?: number;
}

export interface SpotlightReference {
  id: string;
  title: string;
  description: string | null;
  industry: string | null;
  valueEur: number | null;
  usageCount: number;
  documentUrl: string | null;
  tags: string[];
  scoreBps: number;
}

function oneLine(value: string): string {
  let out = '';
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) continue;
    out += value.charAt(i);
  }
  return out.replace(/\s+/g, ' ').trim();
}

function asRecord(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  return value as Record<string, unknown>;
}

function finiteNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

/**
 * Arguments for `spotlight_ref`. Optional fields are sent only when they already
 * fit the tool schema. An empty query is not a call.
 */
export function spotlightRefArguments(input: {
  query: string;
  industry?: string;
  tags?: readonly string[];
  limit?: number;
}): SpotlightRefArgs | null {
  const query = oneLine(input.query);
  if (query === '' || query.length > QUERY_MAX) return null;
  const args: SpotlightRefArgs = { query };
  if (typeof input.industry === 'string') {
    const industry = oneLine(input.industry);
    if (industry !== '' && industry.length <= INDUSTRY_MAX) args.industry = industry;
  }
  if (input.tags && input.tags.length > 0) {
    const tags: string[] = [];
    for (const tag of input.tags) {
      if (tags.length >= TAG_COUNT_MAX) break;
      if (typeof tag !== 'string') continue;
      const cleaned = oneLine(tag);
      if (cleaned === '' || cleaned.length > TAG_MAX) continue;
      tags.push(cleaned);
    }
    if (tags.length > 0) args.tags = tags;
  }
  if (
    typeof input.limit === 'number' &&
    Number.isInteger(input.limit) &&
    input.limit >= 1 &&
    input.limit <= LIMIT_MAX
  ) {
    args.limit = input.limit;
  }
  return args;
}

function textFromContent(content: unknown): string | null {
  if (!Array.isArray(content)) return null;
  const parts: string[] = [];
  for (const part of content) {
    const record = asRecord(part);
    if (!record || record.type !== 'text' || typeof record.text !== 'string') continue;
    parts.push(record.text);
  }
  return parts.length === 0 ? null : parts.join('');
}

function oneReference(value: unknown): SpotlightReference | null {
  const record = asRecord(value);
  if (!record || typeof record.title !== 'string') return null;
  const title = oneLine(record.title);
  if (title === '') return null;
  const description = typeof record.description === 'string' ? oneLine(record.description) : '';
  const industry = typeof record.industry === 'string' ? oneLine(record.industry) : '';
  const documentUrl = typeof record.documentUrl === 'string' ? record.documentUrl.trim() : '';
  const tags: string[] = [];
  if (Array.isArray(record.tags)) {
    for (const tag of record.tags) {
      if (typeof tag !== 'string') continue;
      const cleaned = oneLine(tag);
      if (cleaned !== '') tags.push(cleaned);
    }
  }
  return {
    id: typeof record.id === 'string' ? oneLine(record.id) : '',
    title,
    description: description === '' ? null : description,
    industry: industry === '' ? null : industry,
    valueEur: finiteNumber(record.valueEur),
    usageCount: finiteNumber(record.usageCount) ?? 0,
    documentUrl: documentUrl === '' ? null : documentUrl,
    tags,
    scoreBps: finiteNumber(record.scoreBps) ?? 0,
  };
}

function referencesFrom(value: unknown): SpotlightReference[] | null {
  const record = asRecord(value);
  if (!record || !Array.isArray(record.references)) return null;
  const references: SpotlightReference[] = [];
  for (const item of record.references) {
    const reference = oneReference(item);
    if (reference) references.push(reference);
  }
  return references;
}

/**
 * References from a `tools/call` result. Accepts the BidStack text envelope and a
 * bare `{ references }` object. `null` means the payload is not that result.
 * An empty list is a real answer with nothing in it.
 */
export function parseSpotlightReferences(result: unknown): SpotlightReference[] | null {
  const record = asRecord(result);
  if (!record) return null;
  if (record.isError === true) return null;
  const text = textFromContent(record.content);
  if (text !== null) {
    try {
      return referencesFrom(JSON.parse(text));
    } catch {
      return null;
    }
  }
  if ('result' in record) return parseSpotlightReferences(record.result);
  return referencesFrom(record);
}

/** One citation. Title and description only. `documentUrl` is not included. */
export function citationLine(reference: { title: string; description: string | null }): string {
  const title = oneLine(reference.title);
  if (title === '') return '';
  const description = reference.description === null ? '' : oneLine(reference.description);
  if (description === '') return title;
  return `${title}. ${description}`;
}

export function citationLines(
  references: readonly { title: string; description: string | null }[],
): string[] {
  return references.map((reference) => citationLine(reference)).filter((line) => line !== '');
}

/** Spotlight Ref does not return a film. A document address is not a video src. */
export function spotlightRefFilm(): { src: ''; title: '' } {
  return { src: '', title: '' };
}
