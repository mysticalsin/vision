import { normalizeOrg } from '../detection/normalize.js';
import type { Analysis } from './types.js';

/** Minimum Clairic field confidence required to merge span-grounded candidate organisations (fail-closed). */
export const EXTRACTION_MIN_CONFIDENCE = 0.4;
/** Upper bound on Clairic-extracted organisations merged per video. */
export const EXTRACTION_MAX_ORGS = 32;

export type ExtractionField =
  | {
      type: 'text';
      instructions?: string;
    }
  | {
      type: 'number';
      decimals?: number;
      unit?: string;
      instructions?: string;
    }
  | {
      type: 'date';
      instructions?: string;
    }
  | {
      type: 'list';
      items: 'text' | 'number' | 'date';
      instructions?: string;
    };

export type ExtractionAnswer =
  | {
      type: 'text';
      value: string | null;
      span?: [number, number] | null;
      pNull?: number;
      confidence?: number;
    }
  | {
      type: 'number';
      value: number | null;
      pNull?: number;
      confidence?: number;
    }
  | {
      type: 'date';
      value: string | null;
      pNull?: number;
      confidence?: number;
    }
  | {
      type: 'list';
      value: (string | number)[];
      spans?: ([number, number] | null)[];
      confidence?: number;
    };

export interface ExtractionRequest {
  /** Text state whose character spans anchor extracted text and list answers. */
  state: string;
  /** Named typed extraction fields (`text`, `number`, `date`, `list`). */
  fields: Record<string, ExtractionField>;
  /** Optional JPEG keyframes (at most 4) evaluated alongside the text state. */
  images?: ArrayBuffer[];
}

export interface ExtractionResponse {
  model: string;
  answers: Record<string, ExtractionAnswer>;
  truncated?: boolean;
}

/** Provider-neutral System One extraction model (Cloudflare Clairic / Clairic-flash on Workers AI). */
export interface ExtractionModel {
  extract(request: ExtractionRequest): Promise<ExtractionResponse>;
}

/**
 * Field schema for extracting every organisation / company / brand name mentioned in speech or OCR.
 * Candidates are later calibrated by the System One decision model (`buildOrgCustomerQuestions`).
 */
export function buildOrgExtractionFields(): Record<string, ExtractionField> {
  return {
    mentioned_organizations: {
      type: 'list',
      items: 'text',
      instructions:
        'Every organization, company, client, customer, partner, or brand name explicitly mentioned in the transcript or shown in the on-screen text or keyframes',
    },
  };
}

const SCREEN_SECTION_MARKER = '\nOn-screen text:\n';
const TIMESTAMP_RE = /\[(\d+):(\d{2})\]/g;

/**
 * Maps a Clairic character span `[start, end]` (or fallback text lookup) inside a `buildDecisionState`
 * string back to its exact `speech` | `screen` source and `[mm:ss]` millisecond offset.
 */
export function locateSpanInDecisionState(
  state: string,
  span?: readonly [number, number] | null,
  fallbackText?: string,
): { source: 'speech' | 'screen'; ms: number } {
  let offset = -1;
  if (span && Number.isInteger(span[0]) && span[0] >= 0 && span[0] <= state.length) {
    offset = span[0];
  } else if (fallbackText) {
    offset = state.toLowerCase().indexOf(fallbackText.trim().toLowerCase());
  }

  if (offset < 0) return { source: 'speech', ms: 0 };

  const screenIdx = state.indexOf(SCREEN_SECTION_MARKER);
  const source: 'speech' | 'screen' =
    screenIdx !== -1 && offset >= screenIdx + SCREEN_SECTION_MARKER.length ? 'screen' : 'speech';

  const lineStart = state.lastIndexOf('\n', Math.max(0, offset - 1)) + 1;
  const lineEndRaw = state.indexOf('\n', offset);
  const lineEnd = lineEndRaw === -1 ? state.length : lineEndRaw;
  const line = state.slice(lineStart, lineEnd);

  let ms = 0;
  let match: RegExpExecArray | null;
  TIMESTAMP_RE.lastIndex = 0;
  while ((match = TIMESTAMP_RE.exec(line)) !== null) {
    ms = (Number(match[1]) * 60 + Number(match[2])) * 1000;
    break;
  }

  if (ms === 0 && offset > 0) {
    // If the mention appeared on a wrapped line without a leading timestamp, scan backward within its section.
    const sectionStart =
      source === 'screen' && screenIdx !== -1 ? screenIdx + SCREEN_SECTION_MARKER.length : 0;
    const prefix = state.slice(sectionStart, offset);
    TIMESTAMP_RE.lastIndex = 0;
    while ((match = TIMESTAMP_RE.exec(prefix)) !== null) {
      ms = (Number(match[1]) * 60 + Number(match[2])) * 1000;
    }
  }

  return { source, ms };
}

/**
 * Merges span-grounded organisations extracted by Clairic into the generative analysis's candidate list
 * (deduped by `normalizeOrg`), so missed organisations flow into Clef calibration and `detectCustomers`.
 */
export function mergeExtractedOrganizations(
  existing: Analysis['organizations'],
  state: string,
  extraction: ExtractionResponse | null,
): Analysis['organizations'] {
  if (!extraction) return existing;
  const ans = extraction.answers['mentioned_organizations'];
  if (!ans || ans.type !== 'list' || ans.value.length === 0) return existing;
  if (ans.confidence !== undefined && ans.confidence < EXTRACTION_MIN_CONFIDENCE) return existing;

  const seen = new Set(existing.map((o) => normalizeOrg(o.name)).filter((s) => s !== ''));
  const merged = [...existing];
  let added = 0;

  for (let i = 0; i < ans.value.length && added < EXTRACTION_MAX_ORGS; i++) {
    const raw = ans.value[i];
    if (typeof raw !== 'string') continue;
    const name = raw.trim().slice(0, 200);
    const normalized = normalizeOrg(name);
    if (normalized === '' || seen.has(normalized)) continue;
    seen.add(normalized);
    const span = ans.spans?.[i] ?? null;
    const { source, ms } = locateSpanInDecisionState(state, span, name);
    merged.push({
      name,
      source,
      ms,
      isLikelyCustomer: true,
    });
    added++;
  }

  return merged;
}
