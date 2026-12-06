import type {
  ExtractionAnswer,
  ExtractionField,
  ExtractionModel,
  ExtractionRequest,
  ExtractionResponse,
} from '@vision/core';
import {
  EXTRACTION_FALLBACK_MODEL,
  EXTRACTION_MODEL,
  MAX_FRAME_BYTES,
  MAX_FRAMES,
} from './models.js';
import type { WorkersAiBinding } from './workers-ai.js';

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(1, value));
}

function toBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  let binary = '';
  const step = 0x8000;
  for (let i = 0; i < bytes.length; i += step) {
    binary += String.fromCharCode(...bytes.subarray(i, i + step));
  }
  return btoa(binary);
}

function parseSpan(raw: unknown): [number, number] | null {
  if (
    Array.isArray(raw) &&
    raw.length === 2 &&
    typeof raw[0] === 'number' &&
    typeof raw[1] === 'number' &&
    Number.isInteger(raw[0]) &&
    Number.isInteger(raw[1]) &&
    raw[0] >= 0 &&
    raw[1] >= raw[0]
  ) {
    return [raw[0], raw[1]];
  }
  return null;
}

function parseExtractionAnswers(raw: unknown): Record<string, ExtractionAnswer> {
  if (!isRecord(raw)) return {};
  const rawAnswers = isRecord(raw['answers'])
    ? raw['answers']
    : isRecord(raw['result']) && isRecord(raw['result']['answers'])
      ? raw['result']['answers']
      : null;
  if (!rawAnswers) return {};

  const out: Record<string, ExtractionAnswer> = {};
  for (const [fieldId, entry] of Object.entries(rawAnswers)) {
    if (!isRecord(entry)) continue;
    const type = entry['type'];
    const confidence =
      typeof entry['confidence'] === 'number' && Number.isFinite(entry['confidence'])
        ? clamp01(entry['confidence'])
        : undefined;
    const pNull =
      typeof entry['p_null'] === 'number' && Number.isFinite(entry['p_null'])
        ? clamp01(entry['p_null'])
        : undefined;

    if (type === 'list' || Array.isArray(entry['value'])) {
      const value = Array.isArray(entry['value'])
        ? entry['value'].filter(
            (v): v is string | number => typeof v === 'string' || typeof v === 'number',
          )
        : [];
      const spans = Array.isArray(entry['spans']) ? entry['spans'].map(parseSpan) : undefined;
      out[fieldId] = {
        type: 'list',
        value,
        ...(spans ? { spans } : {}),
        ...(confidence !== undefined ? { confidence } : {}),
      };
      continue;
    }

    if (type === 'number') {
      const val =
        typeof entry['value'] === 'number' && Number.isFinite(entry['value'])
          ? entry['value']
          : null;
      out[fieldId] = {
        type: 'number',
        value: val,
        ...(pNull !== undefined ? { pNull } : {}),
        ...(confidence !== undefined ? { confidence } : {}),
      };
      continue;
    }

    if (type === 'date') {
      const val = typeof entry['value'] === 'string' ? entry['value'] : null;
      out[fieldId] = {
        type: 'date',
        value: val,
        ...(pNull !== undefined ? { pNull } : {}),
        ...(confidence !== undefined ? { confidence } : {}),
      };
      continue;
    }

    if (type === 'text') {
      const val = typeof entry['value'] === 'string' ? entry['value'] : null;
      const span = parseSpan(entry['span']);
      out[fieldId] = {
        type: 'text',
        value: val,
        ...(span ? { span } : {}),
        ...(pNull !== undefined ? { pNull } : {}),
        ...(confidence !== undefined ? { confidence } : {}),
      };
    }
  }

  return out;
}

/** Strips `instructions` from `list` fields as a defensive fallback in case preview schema validation rejects it. */
function stripListInstructions(
  fields: Record<string, ExtractionField>,
): Record<string, ExtractionField> {
  const out: Record<string, ExtractionField> = {};
  for (const [k, field] of Object.entries(fields)) {
    if (field.type === 'list' && field.instructions !== undefined) {
      out[k] = { type: 'list', items: field.items };
    } else {
      out[k] = field;
    }
  }
  return out;
}

interface ClairicProfile {
  bindingModel: string;
  payloadModel: 'clairic' | 'clairic-flash';
  vision: boolean;
  stripListInstructions?: boolean;
}

const CLAIRIC_VISION_PROFILES: readonly ClairicProfile[] = [
  { bindingModel: EXTRACTION_MODEL, payloadModel: 'clairic', vision: true },
  {
    bindingModel: EXTRACTION_MODEL,
    payloadModel: 'clairic',
    vision: true,
    stripListInstructions: true,
  },
  { bindingModel: EXTRACTION_FALLBACK_MODEL, payloadModel: 'clairic-flash', vision: true },
  { bindingModel: EXTRACTION_MODEL, payloadModel: 'clairic', vision: false },
  { bindingModel: EXTRACTION_FALLBACK_MODEL, payloadModel: 'clairic-flash', vision: false },
];

const CLAIRIC_TEXT_PROFILES: readonly ClairicProfile[] = [
  { bindingModel: EXTRACTION_MODEL, payloadModel: 'clairic', vision: false },
  {
    bindingModel: EXTRACTION_MODEL,
    payloadModel: 'clairic',
    vision: false,
    stripListInstructions: true,
  },
  { bindingModel: EXTRACTION_FALLBACK_MODEL, payloadModel: 'clairic-flash', vision: false },
];

/**
 * Cloudflare Workers AI System One extraction adapter (`@cf/cloudflare/clairic` with fallback to
 * `@cf/cloudflare/clairic-flash`). Zero Data Retention, Vision + PDFs, $0 output token billing.
 * Preview model: callers should always treat failures as fail-soft.
 */
export class WorkersAiExtractionModel implements ExtractionModel {
  constructor(private readonly ai: WorkersAiBinding) {}

  async extract(request: ExtractionRequest): Promise<ExtractionResponse> {
    if (Object.keys(request.fields).length === 0) {
      return { model: EXTRACTION_MODEL, answers: {} };
    }

    const encodedImages = (request.images ?? [])
      .filter((img) => img.byteLength > 0 && img.byteLength <= MAX_FRAME_BYTES)
      .slice(0, MAX_FRAMES)
      .map((img) => `data:image/jpeg;base64,${toBase64(img)}`);

    const hasListInstructions = Object.values(request.fields).some(
      (f) => f.type === 'list' && f.instructions !== undefined,
    );
    const profiles = (
      encodedImages.length > 0 ? CLAIRIC_VISION_PROFILES : CLAIRIC_TEXT_PROFILES
    ).filter((p) => !p.stripListInstructions || hasListInstructions);

    let lastError: unknown;
    for (const profile of profiles) {
      const payload: Record<string, unknown> = {
        model: profile.payloadModel,
        state: request.state,
        fields: profile.stripListInstructions
          ? stripListInstructions(request.fields)
          : request.fields,
      };
      if (profile.vision && encodedImages.length > 0) {
        payload['images'] = encodedImages;
      }
      try {
        const raw = await this.ai.run(profile.bindingModel, payload);
        const answers = parseExtractionAnswers(raw);
        if (Object.keys(answers).length === 0) {
          lastError = new Error('Extraction model returned no usable answers');
          continue;
        }
        const model =
          isRecord(raw) && typeof raw['model'] === 'string' && raw['model'].trim() !== ''
            ? raw['model'].trim()
            : profile.bindingModel;
        const truncated =
          isRecord(raw) && typeof raw['truncated'] === 'boolean' ? raw['truncated'] : undefined;
        return {
          model,
          answers,
          ...(truncated !== undefined ? { truncated } : {}),
        };
      } catch (err) {
        lastError = err;
      }
    }

    throw lastError instanceof Error
      ? lastError
      : new Error('All Workers AI extraction models failed');
  }
}

const FAKE_ORG_PATTERN =
  /\b([A-Z][A-Za-z0-9&]+(?:\s+[A-Z][A-Za-z0-9&]+){0,2}\s+(?:Logistics|Corp|Corporation|Inc|Ltd|SA|Group|Bank|Airlines|Motors|Energy|Supply|Labs|Systems))\b/g;

/** Deterministic offline System One extraction model for local dev, E2E, and unit tests. */
export class FakeExtractionModel implements ExtractionModel {
  async extract(request: ExtractionRequest): Promise<ExtractionResponse> {
    const answers: Record<string, ExtractionAnswer> = {};
    for (const [fieldId, field] of Object.entries(request.fields)) {
      if (field.type === 'list' && field.items === 'text') {
        const value: string[] = [];
        const spans: [number, number][] = [];
        const seen = new Set<string>();
        FAKE_ORG_PATTERN.lastIndex = 0;
        let match: RegExpExecArray | null;
        while ((match = FAKE_ORG_PATTERN.exec(request.state)) !== null) {
          const text = match[1]!;
          const key = text.toLowerCase();
          if (seen.has(key)) continue;
          seen.add(key);
          value.push(text);
          spans.push([match.index, match.index + text.length]);
        }
        answers[fieldId] = { type: 'list', value, spans, confidence: 0.92 };
      } else if (field.type === 'text') {
        answers[fieldId] = { type: 'text', value: null, pNull: 1, confidence: 0.9 };
      } else if (field.type === 'number') {
        answers[fieldId] = { type: 'number', value: null, pNull: 1, confidence: 0.9 };
      } else {
        answers[fieldId] = { type: 'date', value: null, pNull: 1, confidence: 0.9 };
      }
    }
    return { model: 'fake-extraction', answers, truncated: false };
  }
}
