import {
  DECISION_MAX_AUDIO_BYTES,
  DECISION_MAX_AUDIO_CLIPS,
  DECISION_MAX_AUDIO_DURATION_MS,
  DECISION_MAX_COMBINED_MEDIA_BYTES,
  DECISION_MAX_QUESTIONS,
  DECISION_MAX_VIDEO_BYTES,
  DECISION_MAX_VIDEO_CLIPS,
  DECISION_MAX_VIDEO_DURATION_MS,
  DECISION_NONE_OPTION,
  type DecisionAnswer,
  type DecisionModel,
  type DecisionQuestion,
  type DecisionRequest,
  type DecisionResponse,
} from '@vision/core';
import {
  DECISION_FALLBACK_MODEL,
  DECISION_MODEL,
  DECISION_OMNI_MODEL,
  MAX_FRAME_BYTES,
  MAX_FRAMES,
} from './models.js';
import type { WorkersAiBinding } from './workers-ai.js';

const DEFAULT_KEV_MODEL = 'kev-latest';
const DEFAULT_KEV_TIMEOUT_MS = 15_000;

const KNOWN_NON_CUSTOMERS = new Set([
  'mantu',
  'amaris',
  'pulsar',
  'littlebig connection',
  'eleven',
  'cloudflare',
  'aws',
  'amazon web services',
  'microsoft',
  'azure',
  'google',
  'gcp',
  'docker',
  'ffmpeg',
  'react',
  'snowflake',
  'databricks',
  'openai',
  'anthropic',
  'stripe',
  'github',
]);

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

function parseNumberMap(raw: unknown): Record<string, number> {
  if (!isRecord(raw)) return {};
  const out: Record<string, number> = {};
  for (const [k, v] of Object.entries(raw)) {
    if (typeof v === 'number' && Number.isFinite(v)) out[k] = clamp01(v);
  }
  return out;
}

function parseStringMap(raw: unknown): Record<string, string> {
  if (!isRecord(raw)) return {};
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(raw)) {
    if (typeof v === 'string') out[k] = v;
  }
  return out;
}

/**
 * Normalizes a System One response from either Cloudflare Clef or `jaredpalmer/kev` `/v1/systemone`.
 */
function parseDecisionAnswers(raw: unknown): Record<string, DecisionAnswer> {
  if (!isRecord(raw)) return {};
  const rawAnswers = isRecord(raw['answers'])
    ? raw['answers']
    : isRecord(raw['result']) && isRecord(raw['result']['answers'])
      ? raw['result']['answers']
      : null;
  if (!rawAnswers) return {};

  const answers: Record<string, DecisionAnswer> = {};
  for (const [qid, entry] of Object.entries(rawAnswers)) {
    if (typeof entry === 'number' && Number.isFinite(entry)) {
      answers[qid] = { type: 'noul', noul: clamp01(entry) };
      continue;
    }
    if (!isRecord(entry)) continue;
    const type = entry['type'];
    if (type === 'noul' || (type === undefined && typeof entry['noul'] === 'number')) {
      if (typeof entry['noul'] === 'number' && Number.isFinite(entry['noul'])) {
        answers[qid] = { type: 'noul', noul: clamp01(entry['noul']) };
      }
      continue;
    }
    if (type === 'choice' || (type === undefined && typeof entry['choice'] === 'string')) {
      if (typeof entry['choice'] === 'string') {
        const confidence =
          typeof entry['confidence'] === 'number' && Number.isFinite(entry['confidence'])
            ? clamp01(entry['confidence'])
            : 0;
        answers[qid] = {
          type: 'choice',
          choice: entry['choice'],
          confidence,
          probabilities: parseNumberMap(entry['probabilities']),
        };
      }
      continue;
    }
    if (type === 'score' || (type === undefined && typeof entry['score'] === 'number')) {
      if (typeof entry['score'] === 'number' && Number.isFinite(entry['score'])) {
        const confidence =
          typeof entry['confidence'] === 'number' && Number.isFinite(entry['confidence'])
            ? clamp01(entry['confidence'])
            : 0;
        answers[qid] = {
          type: 'score',
          score: entry['score'],
          confidence,
          legend: parseStringMap(entry['legend']),
          probabilities: parseNumberMap(entry['probabilities']),
        };
      }
    }
  }
  return answers;
}

function batchQuestions(
  questions: Record<string, DecisionQuestion>,
  maxBatchSize: number = DECISION_MAX_QUESTIONS,
): Record<string, DecisionQuestion>[] {
  const entries = Object.entries(questions);
  if (entries.length === 0) return [];
  const batches: Record<string, DecisionQuestion>[] = [];
  for (let i = 0; i < entries.length; i += maxBatchSize) {
    batches.push(Object.fromEntries(entries.slice(i, i + maxBatchSize)));
  }
  return batches;
}

interface ClefProfile {
  bindingModel: string;
  payloadModel: 'clef-omni' | 'clef-flash' | 'clef';
  vision: boolean;
  omniMedia: boolean;
}

const CLEF_OMNI_PROFILES: readonly ClefProfile[] = [
  { bindingModel: DECISION_OMNI_MODEL, payloadModel: 'clef-omni', vision: true, omniMedia: true },
  { bindingModel: DECISION_MODEL, payloadModel: 'clef-flash', vision: true, omniMedia: false },
  {
    bindingModel: DECISION_FALLBACK_MODEL,
    payloadModel: 'clef',
    vision: true,
    omniMedia: false,
  },
  { bindingModel: DECISION_MODEL, payloadModel: 'clef-flash', vision: false, omniMedia: false },
  {
    bindingModel: DECISION_FALLBACK_MODEL,
    payloadModel: 'clef',
    vision: false,
    omniMedia: false,
  },
];

const CLEF_VISION_PROFILES: readonly ClefProfile[] = [
  { bindingModel: DECISION_MODEL, payloadModel: 'clef-flash', vision: true, omniMedia: false },
  { bindingModel: DECISION_OMNI_MODEL, payloadModel: 'clef-omni', vision: true, omniMedia: false },
  {
    bindingModel: DECISION_FALLBACK_MODEL,
    payloadModel: 'clef',
    vision: true,
    omniMedia: false,
  },
  { bindingModel: DECISION_MODEL, payloadModel: 'clef-flash', vision: false, omniMedia: false },
  {
    bindingModel: DECISION_FALLBACK_MODEL,
    payloadModel: 'clef',
    vision: false,
    omniMedia: false,
  },
];

const CLEF_TEXT_PROFILES: readonly ClefProfile[] = [
  { bindingModel: DECISION_MODEL, payloadModel: 'clef-flash', vision: false, omniMedia: false },
  { bindingModel: DECISION_OMNI_MODEL, payloadModel: 'clef-omni', vision: false, omniMedia: false },
  {
    bindingModel: DECISION_FALLBACK_MODEL,
    payloadModel: 'clef',
    vision: false,
    omniMedia: false,
  },
];

function encodeOmniMedia(request: DecisionRequest): { audio: string[]; videos: string[] } {
  let remainingBytes = DECISION_MAX_COMBINED_MEDIA_BYTES;
  const videos: string[] = [];
  for (const clip of (request.videos ?? []).slice(0, DECISION_MAX_VIDEO_CLIPS)) {
    const size = clip.bytes.byteLength;
    if (size <= 0 || size > DECISION_MAX_VIDEO_BYTES || size > remainingBytes) continue;
    if (clip.durationMs !== undefined && clip.durationMs > DECISION_MAX_VIDEO_DURATION_MS) continue;
    videos.push(`data:${clip.mimeType};base64,${toBase64(clip.bytes)}`);
    remainingBytes -= size;
  }

  const audio: string[] = [];
  for (const clip of (request.audio ?? []).slice(0, DECISION_MAX_AUDIO_CLIPS)) {
    const size = clip.bytes.byteLength;
    if (size <= 0 || size > DECISION_MAX_AUDIO_BYTES || size > remainingBytes) continue;
    if (clip.durationMs !== undefined && clip.durationMs > DECISION_MAX_AUDIO_DURATION_MS) continue;
    audio.push(`data:${clip.mimeType};base64,${toBase64(clip.bytes)}`);
    remainingBytes -= size;
  }

  return { audio, videos };
}

/**
 * Cloudflare Workers AI System One adapter:
 * - Routes requests carrying native audio/video clips to `@cf/cloudflare/clef-omni` (30B MoE, 3B active, 64k ctx).
 * - Routes text/image-only requests to `@cf/cloudflare/clef-flash` ($0.038/M) with fallback to `clef-omni` and `clef`.
 * Zero Data Retention and $0 output token billing across all three models.
 */
export class WorkersAiDecisionModel implements DecisionModel {
  constructor(private readonly ai: WorkersAiBinding) {}

  async decide(request: DecisionRequest): Promise<DecisionResponse> {
    const batches = batchQuestions(request.questions, DECISION_MAX_QUESTIONS);
    if (batches.length === 0) return { model: DECISION_MODEL, answers: {} };

    const encodedImages = (request.images ?? [])
      .filter((img) => img.byteLength > 0 && img.byteLength <= MAX_FRAME_BYTES)
      .slice(0, MAX_FRAMES)
      .map((img) => `data:image/jpeg;base64,${toBase64(img)}`);
    const { audio: encodedAudio, videos: encodedVideos } = encodeOmniMedia(request);
    const hasOmniMedia = encodedAudio.length > 0 || encodedVideos.length > 0;

    const profiles = hasOmniMedia
      ? CLEF_OMNI_PROFILES
      : encodedImages.length > 0
        ? CLEF_VISION_PROFILES
        : CLEF_TEXT_PROFILES;
    const merged: Record<string, DecisionAnswer> = {};
    let usedModel = hasOmniMedia ? DECISION_OMNI_MODEL : DECISION_MODEL;

    for (const batch of batches) {
      let lastError: unknown;
      let resolved = false;
      for (const profile of profiles) {
        const payload: Record<string, unknown> = {
          model: profile.payloadModel,
          state: request.state,
          questions: batch,
        };
        if (profile.vision && encodedImages.length > 0) {
          payload['images'] = encodedImages;
        }
        if (profile.omniMedia && encodedAudio.length > 0) {
          payload['audio'] = encodedAudio;
        }
        if (profile.omniMedia && encodedVideos.length > 0) {
          payload['videos'] = encodedVideos;
        }
        try {
          const raw = await this.ai.run(profile.bindingModel, payload);
          const parsed = parseDecisionAnswers(raw);
          if (Object.keys(parsed).length === 0) {
            lastError = new Error('Decision model returned no usable answers');
            continue;
          }
          Object.assign(merged, parsed);
          usedModel = profile.bindingModel;
          resolved = true;
          break;
        } catch (err) {
          lastError = err;
        }
      }
      if (!resolved) {
        throw lastError instanceof Error
          ? lastError
          : new Error('All Workers AI decision models failed');
      }
    }

    return { model: usedModel, answers: merged };
  }
}

export interface HttpKevDecisionOptions {
  /** Base URL of the Kev or TypeSafe System One server (e.g. `https://org--kev-serve.modal.run`). */
  endpoint: string;
  /** Optional Bearer API key (`Authorization: Bearer <key>`). */
  apiKey?: string;
  /** Model identifier sent in `{ model }`; defaults to `'kev-latest'`. */
  model?: string;
  /** Per-request timeout in milliseconds; defaults to 15_000. */
  timeoutMs?: number;
  /** Injectable fetch for unit tests. */
  fetchImpl?: typeof fetch;
}

function systemOneUrl(endpoint: string): string {
  const trimmed = endpoint.trim().replace(/\/+$/, '');
  return trimmed.endsWith('/v1/systemone') ? trimmed : `${trimmed}/v1/systemone`;
}

/**
 * HTTP adapter for a self-hosted or Modal-deployed `jaredpalmer/kev` (or TypeSafe Jev) `/v1/systemone` server.
 * Sends text-only `{ state, model, questions }`, refuses HTTP redirects so Bearer tokens cannot leak,
 * and never exposes response bodies or credentials in errors.
 */
export class HttpKevDecisionModel implements DecisionModel {
  private readonly url: string;
  private readonly apiKey: string | undefined;
  private readonly model: string;
  private readonly timeoutMs: number;
  private readonly fetchImpl: typeof fetch;

  constructor(options: HttpKevDecisionOptions) {
    this.url = systemOneUrl(options.endpoint);
    this.apiKey = options.apiKey;
    this.model = options.model?.trim() || DEFAULT_KEV_MODEL;
    this.timeoutMs = options.timeoutMs ?? DEFAULT_KEV_TIMEOUT_MS;
    this.fetchImpl = options.fetchImpl ?? fetch;
  }

  async decide(request: DecisionRequest): Promise<DecisionResponse> {
    const batches = batchQuestions(request.questions, DECISION_MAX_QUESTIONS);
    if (batches.length === 0) return { model: this.model, answers: {} };

    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      Accept: 'application/json',
    };
    if (this.apiKey) headers['Authorization'] = `Bearer ${this.apiKey}`;

    const merged: Record<string, DecisionAnswer> = {};
    let returnedModel = this.model;

    for (const batch of batches) {
      const response = await this.fetchImpl(this.url, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          state: request.state,
          model: this.model,
          questions: batch,
        }),
        redirect: 'error',
        signal: AbortSignal.timeout(this.timeoutMs),
      });

      if (!response.ok) {
        throw new Error(`Decision endpoint returned HTTP ${response.status}`);
      }

      const json: unknown = await response.json();
      const parsed = parseDecisionAnswers(json);
      if (Object.keys(parsed).length === 0) {
        throw new Error('Decision endpoint returned no usable answers');
      }
      if (isRecord(json) && typeof json['model'] === 'string' && json['model'].trim() !== '') {
        returnedModel = json['model'].trim();
      }
      Object.assign(merged, parsed);
    }

    return { model: returnedModel, answers: merged };
  }
}

/** Deterministic offline System One decision model for local dev, E2E, and unit tests. */
export class FakeDecisionModel implements DecisionModel {
  async decide(request: DecisionRequest): Promise<DecisionResponse> {
    const lowerState = request.state.toLowerCase();
    const mentionsCustomer =
      /\b(acme|client|customer|confidential)\b/i.test(lowerState) &&
      !/\banonymi[sz]ed\b/i.test(lowerState);

    const answers: Record<string, DecisionAnswer> = {};
    for (const [qid, q] of Object.entries(request.questions)) {
      if (q.type === 'noul') {
        if (qid === 'contains_customer_identity') {
          answers[qid] = { type: 'noul', noul: mentionsCustomer ? 0.85 : 0.1 };
        } else if (qid.startsWith('org_')) {
          const match = /is "([^"]+)"/i.exec(q.instructions);
          const orgName = match?.[1]?.trim().toLowerCase() ?? '';
          const isNonCustomer = orgName !== '' && KNOWN_NON_CUSTOMERS.has(orgName);
          answers[qid] = { type: 'noul', noul: isNonCustomer ? 0.08 : 0.82 };
        } else {
          const match = /"([^"]+)"/.exec(q.instructions);
          const term = match?.[1]?.trim().toLowerCase() ?? '';
          const hit = term !== '' && lowerState.includes(term);
          answers[qid] = { type: 'noul', noul: hit ? 0.78 : 0.15 };
        }
      } else if (q.type === 'choice') {
        const keys = Object.keys(q.criteria);
        const matched = keys.find(
          (k) => k !== DECISION_NONE_OPTION && lowerState.includes(k.toLowerCase()),
        );
        const picked =
          matched ?? (DECISION_NONE_OPTION in q.criteria ? DECISION_NONE_OPTION : (keys[0] ?? ''));
        const confidence = matched ? 0.85 : 0.2;
        const restCount = Math.max(1, keys.length - 1);
        const pickedProb = keys.length <= 1 ? 1 : matched ? 0.85 : 1 / keys.length;
        const otherProb = keys.length <= 1 ? 0 : (1 - pickedProb) / restCount;
        const probabilities: Record<string, number> = {};
        for (const k of keys) {
          probabilities[k] = Number((k === picked ? pickedProb : otherProb).toFixed(4));
        }
        answers[qid] = { type: 'choice', choice: picked, confidence, probabilities };
      } else {
        const levels = q.criteria.length;
        const level = mentionsCustomer ? Math.max(0, levels - 1) : 0;
        const legend: Record<string, string> = {};
        const probabilities: Record<string, number> = {};
        for (let i = 0; i < levels; i++) {
          legend[String(i)] = q.criteria[i] ?? '';
          probabilities[String(i)] =
            levels <= 1 ? 1 : i === level ? 0.85 : Number((0.15 / (levels - 1)).toFixed(4));
        }
        answers[qid] = { type: 'score', score: level, confidence: 0.8, legend, probabilities };
      }
    }

    return { model: 'fake-decision', answers };
  }
}
