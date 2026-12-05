import {
  analysisJsonSchema,
  AppError,
  buildAnalysisSystemPrompt,
  buildAnalysisUserText,
  correctionPrompt,
  normalizeAnalysis,
  rawAnalysisSchema,
  SUMMARY_MAX,
  TITLE_MAX,
  type Ai,
  type Analysis,
  type AnalyzeInput,
  type Transcription,
} from '@vision/core';
import {
  ANALYSIS_FALLBACK_TEXT_MODEL,
  ANALYSIS_FALLBACK_VISION_MODEL,
  ANALYSIS_MODEL,
  EMBED_BATCH_SIZE,
  EMBED_DIMENSIONS,
  EMBED_MODEL,
  MAX_FRAME_BYTES,
  MAX_FRAMES,
  TRANSCRIBE_MODEL,
} from './models.js';

/** The slice of the Workers AI binding this adapter uses (`env.AI` satisfies it; tests pass a mock). */
export interface WorkersAiBinding {
  run(model: string, input: unknown): Promise<unknown>;
}

const ANALYSIS_MAX_TOKENS = 4096;
/** Char budget for text-only fallback models with a 24k-token context window. */
const TEXT_FALLBACK_MAX_CHARS = 48_000;

const GUIDED_DECODING_OMIT_KEYS = new Set([
  '$schema',
  'minLength',
  'maxLength',
  'minimum',
  'maximum',
]);

/**
 * Strips `$schema` and numeric/string bound keywords (`minLength`, `maxLength`, `minimum`, `maximum`)
 * before sending the schema to Workers AI guided-JSON engines (vLLM/XGrammar/Outlines), which can reject
 * or fail to compile large range bounds (such as `maxLength: 600` or `maximum: 9007199254740991`).
 * Exact bounds are still strictly validated locally by `rawAnalysisSchema`.
 */
function stripGuidedConstraints(node: unknown): unknown {
  if (Array.isArray(node)) return node.map(stripGuidedConstraints);
  if (!isRecord(node)) return node;
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(node)) {
    if (GUIDED_DECODING_OMIT_KEYS.has(key)) continue;
    out[key] = stripGuidedConstraints(value);
  }
  return out;
}

const CLEAN_ANALYSIS_SCHEMA = stripGuidedConstraints(analysisJsonSchema) as Record<string, unknown>;
const PLAIN_JSON_SCHEMA_HINT =
  '\n\nReturn a single JSON object matching this exact schema:\n' +
  JSON.stringify(CLEAN_ANALYSIS_SCHEMA);

const LANGUAGE_ALIASES: Readonly<Record<string, string>> = {
  english: 'en',
  french: 'fr',
  français: 'fr',
  francais: 'fr',
  spanish: 'es',
  español: 'es',
  german: 'de',
  deutsch: 'de',
  italian: 'it',
  italiano: 'it',
  portuguese: 'pt',
  dutch: 'nl',
  japanese: 'ja',
  chinese: 'zh',
  korean: 'ko',
  arabic: 'ar',
  none: 'und',
  unknown: 'und',
  'n/a': 'und',
  na: 'und',
  silent: 'und',
};

const NULL_STRINGS = new Set(['', 'none', 'null', 'n/a', 'na', 'unknown']);

const SPEECH_SOURCES = new Set(['speech', 'audio', 'transcript', 'spoken', 'voice', 'narration']);
const SCREEN_SOURCES = new Set([
  'screen',
  'ocr',
  'visual',
  'slide',
  'on-screen',
  'on_screen',
  'frame',
  'image',
  'video',
  'ui',
]);

function toBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  let binary = '';
  const step = 0x8000; // keeps String.fromCharCode's argument list small
  for (let i = 0; i < bytes.length; i += step) {
    binary += String.fromCharCode(...bytes.subarray(i, i + step));
  }
  return btoa(binary);
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

/** Latest time mentioned in the input; the fallback duration when the caller gives none. */
function observedDurationMs(input: AnalyzeInput): number {
  let max = 0;
  for (const m of input.transcript.matchAll(/^\[(\d+):(\d{2})\]/gm)) {
    max = Math.max(max, (Number(m[1]) * 60 + Number(m[2])) * 1000);
  }
  for (const s of input.screenText) max = Math.max(max, s.ms);
  for (const f of input.frames) max = Math.max(max, f.ms);
  return max;
}

/** Extracts the first balanced `{ ... }` JSON object from surrounding prose while respecting string escapes. */
function extractBalancedObject(text: string): string | null {
  const start = text.indexOf('{');
  if (start === -1) return null;
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = start; i < text.length; i++) {
    const ch = text[i];
    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (ch === '\\') {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }
    if (ch === '"') {
      inString = true;
    } else if (ch === '{') {
      depth++;
    } else if (ch === '}') {
      depth--;
      if (depth === 0) return text.slice(start, i + 1);
    }
  }
  return null;
}

/** Pulls the JSON answer out of a chat-completions (or `{response}`) reply; throws on anything unusable. */
function extractJson(result: unknown): unknown {
  let content: unknown = result;
  if (isRecord(result)) {
    const choices = result['choices'];
    const first = Array.isArray(choices) ? choices[0] : undefined;
    const message = isRecord(first) ? first['message'] : undefined;
    if (isRecord(message)) {
      const msgContent = message['content'];
      const hasUsableContent =
        isRecord(msgContent) || (typeof msgContent === 'string' && msgContent.trim() !== '');
      const reasoning = message['reasoning_content'] ?? message['reasoning'];
      content = !hasUsableContent && typeof reasoning === 'string' ? reasoning : msgContent;
    } else if ('response' in result) {
      content = result['response'];
    }
  }
  if (typeof content !== 'string') {
    if (isRecord(content)) return content;
    throw new Error('the model returned no content');
  }
  const stripped = content
    .trim()
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/, '')
    .trim();
  try {
    return JSON.parse(stripped);
  } catch {
    const balanced = extractBalancedObject(stripped);
    if (balanced !== null) return JSON.parse(balanced);
    throw new Error('the answer was not valid JSON');
  }
}

function normalizeLanguageCode(raw: unknown): string {
  if (typeof raw !== 'string') return 'und';
  const cleaned = raw.trim().toLowerCase();
  if (cleaned === '') return 'und';
  const alias = LANGUAGE_ALIASES[cleaned];
  if (alias) return alias;
  // Regional tags like "en-US" or "fr_FR" -> primary ISO 639-1 subtag.
  const subtag = cleaned.split(/[-_]/)[0] ?? cleaned;
  if (subtag.length >= 2 && subtag.length <= 8 && /^[a-z]+$/.test(subtag)) return subtag;
  return cleaned.length >= 2 && cleaned.length <= 8 ? cleaned : 'und';
}

function normalizeNullableTerm(raw: unknown): string | null {
  if (raw === null || raw === undefined) return null;
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  return NULL_STRINGS.has(trimmed.toLowerCase()) ? null : trimmed;
}

function normalizeNonNegativeInt(raw: unknown): number | undefined {
  if (typeof raw === 'number' && Number.isFinite(raw)) return Math.max(0, Math.round(raw));
  if (typeof raw === 'string' && raw.trim() !== '') {
    const parsed = Number(raw);
    if (Number.isFinite(parsed)) return Math.max(0, Math.round(parsed));
  }
  return undefined;
}

function normalizeBoolean(raw: unknown): boolean {
  if (typeof raw === 'boolean') return raw;
  if (typeof raw === 'string') return raw.trim().toLowerCase() === 'true';
  return false;
}

/**
 * Coerces harmless LLM formatting quirks (empty string vs null, float/string timestamps, full language names,
 * silent-video empty language, missing empty arrays) before strict Zod validation.
 * When `clipLongFields` is true (retry or fallback), clips overlong title/summary instead of failing the video.
 */
function coerceCandidate(value: unknown, clipLongFields: boolean): unknown {
  if (!isRecord(value)) return value;
  const out: Record<string, unknown> = { ...value };

  if (
    clipLongFields &&
    typeof out['title'] === 'string' &&
    out['title'].trim().length > TITLE_MAX
  ) {
    out['title'] = out['title'].trim().slice(0, TITLE_MAX);
  }
  if (
    clipLongFields &&
    typeof out['summary'] === 'string' &&
    out['summary'].trim().length > SUMMARY_MAX
  ) {
    out['summary'] = out['summary'].trim().slice(0, SUMMARY_MAX);
  }

  out['language'] = normalizeLanguageCode(out['language']);
  out['serviceLine'] = normalizeNullableTerm(out['serviceLine']);
  out['offer'] = normalizeNullableTerm(out['offer']);

  if (out['useCases'] === null || out['useCases'] === undefined) {
    out['useCases'] = [];
  } else if (Array.isArray(out['useCases'])) {
    out['useCases'] = out['useCases']
      .filter((u): u is string => typeof u === 'string' && u.trim() !== '')
      .map((u) => u.trim());
  }

  if (out['chapters'] === null || out['chapters'] === undefined) {
    out['chapters'] = [];
  } else if (Array.isArray(out['chapters'])) {
    out['chapters'] = out['chapters']
      .filter(isRecord)
      .map((ch) => ({
        startMs: normalizeNonNegativeInt(ch['startMs']) ?? ch['startMs'],
        title: typeof ch['title'] === 'string' ? ch['title'].trim().slice(0, 200) : ch['title'],
      }))
      .filter((ch) => typeof ch.title === 'string' && ch.title.length > 0);
  }

  if (out['organizations'] === null || out['organizations'] === undefined) {
    out['organizations'] = [];
  } else if (Array.isArray(out['organizations'])) {
    out['organizations'] = out['organizations']
      .filter(isRecord)
      .map((org) => {
        const rawSource =
          typeof org['source'] === 'string' ? org['source'].trim().toLowerCase() : '';
        const source = SPEECH_SOURCES.has(rawSource)
          ? 'speech'
          : SCREEN_SOURCES.has(rawSource)
            ? 'screen'
            : org['source'];
        return {
          name: typeof org['name'] === 'string' ? org['name'].trim().slice(0, 200) : org['name'],
          source,
          ms: normalizeNonNegativeInt(org['ms']) ?? 0,
          isLikelyCustomer: normalizeBoolean(org['isLikelyCustomer']),
        };
      })
      .filter((org) => typeof org.name === 'string' && org.name.length > 0);
  }

  return out;
}

interface AnalysisProfile {
  model: string;
  vision: boolean;
  schemaStyle: 'openai' | 'native' | 'none';
  maxTokensKey: 'max_completion_tokens' | 'max_tokens';
  maxAttempts: number;
  disableThinking?: boolean;
}

const ANALYSIS_PROFILES: readonly AnalysisProfile[] = [
  {
    model: ANALYSIS_MODEL,
    vision: true,
    schemaStyle: 'openai',
    maxTokensKey: 'max_completion_tokens',
    maxAttempts: 2,
    disableThinking: true,
  },
  {
    model: ANALYSIS_MODEL,
    vision: true,
    schemaStyle: 'none',
    maxTokensKey: 'max_completion_tokens',
    maxAttempts: 1,
    disableThinking: true,
  },
  {
    model: ANALYSIS_FALLBACK_VISION_MODEL,
    vision: true,
    schemaStyle: 'native',
    maxTokensKey: 'max_tokens',
    maxAttempts: 1,
  },
  {
    model: ANALYSIS_FALLBACK_TEXT_MODEL,
    vision: false,
    schemaStyle: 'native',
    maxTokensKey: 'max_tokens',
    maxAttempts: 1,
  },
  {
    model: ANALYSIS_FALLBACK_TEXT_MODEL,
    vision: false,
    schemaStyle: 'none',
    maxTokensKey: 'max_tokens',
    maxAttempts: 1,
  },
];

/**
 * Trims transcript and screenText before `buildAnalysisUserText` so the closing untrusted-content
 * boundary is always preserved on smaller-context text-only fallback models.
 */
function truncateInputForTextBudget(input: AnalyzeInput, maxChars: number): AnalyzeInput {
  const transcriptBudget = Math.floor(maxChars * 0.65);
  const screenBudget = maxChars - transcriptBudget;
  const transcript =
    input.transcript.length > transcriptBudget
      ? input.transcript.slice(0, transcriptBudget)
      : input.transcript;
  const screenText: AnalyzeInput['screenText'] = [];
  let used = 0;
  for (const entry of input.screenText) {
    const lineCost = entry.text.length + 24;
    if (used + lineCost > screenBudget) break;
    screenText.push(entry);
    used += lineCost;
  }
  return { ...input, transcript, screenText, frames: [] };
}

export class WorkersAi implements Ai {
  constructor(private readonly ai: WorkersAiBinding) {}

  async transcribe(audio: ArrayBuffer, startMs: number): Promise<Transcription> {
    const none: Transcription = { language: 'und', segments: [] };
    if (audio.byteLength === 0) return none;

    const out = await this.ai.run(TRANSCRIBE_MODEL, {
      audio: toBase64(audio),
      task: 'transcribe',
      vad_filter: true,
    });
    if (!isRecord(out)) return none;

    const segments: Transcription['segments'] = [];
    const raw = Array.isArray(out['segments']) ? out['segments'] : [];
    for (const s of raw) {
      if (!isRecord(s) || typeof s['text'] !== 'string' || typeof s['start'] !== 'number') continue;
      const text = s['text'].trim();
      if (text === '') continue;
      const end = typeof s['end'] === 'number' ? s['end'] : s['start'];
      segments.push({
        startMs: startMs + Math.round(s['start'] * 1000),
        endMs: startMs + Math.round(end * 1000),
        text,
      });
    }
    if (segments.length === 0) return none;

    const info = out['transcription_info'];
    const lang = isRecord(info) && typeof info['language'] === 'string' ? info['language'] : '';
    return { language: lang.trim().toLowerCase() || 'und', segments };
  }

  async analyze(input: AnalyzeInput): Promise<Analysis> {
    const durationMs = input.durationMs ?? observedDurationMs(input);
    const frames = input.frames
      .filter((f) => f.jpeg.byteLength <= MAX_FRAME_BYTES)
      .slice(0, MAX_FRAMES);
    const boundary = crypto.randomUUID();
    const systemPrompt = buildAnalysisSystemPrompt(boundary);
    const visionUserText = buildAnalysisUserText({ ...input, frames }, durationMs, boundary);
    const textOnlyUserText = buildAnalysisUserText(
      truncateInputForTextBudget(input, TEXT_FALLBACK_MAX_CHARS),
      durationMs,
      boundary,
    );

    let lastCallError: unknown;
    let sawInvalidOutput = false;

    for (let profileIndex = 0; profileIndex < ANALYSIS_PROFILES.length; profileIndex++) {
      const profile = ANALYSIS_PROFILES[profileIndex]!;
      const userContent =
        profile.vision && frames.length > 0
          ? [
              { type: 'text', text: visionUserText },
              ...frames.map((f) => ({
                type: 'image_url',
                image_url: { url: `data:image/jpeg;base64,${toBase64(f.jpeg)}` },
              })),
            ]
          : profile.vision
            ? visionUserText
            : textOnlyUserText;

      const messages: { role: string; content: unknown }[] = [
        {
          role: 'system',
          content:
            profile.schemaStyle === 'none' ? systemPrompt + PLAIN_JSON_SCHEMA_HINT : systemPrompt,
        },
        { role: 'user', content: userContent },
      ];

      for (let attempt = 0; attempt < profile.maxAttempts; attempt++) {
        const payload: Record<string, unknown> = {
          messages,
          temperature: 0,
          [profile.maxTokensKey]: ANALYSIS_MAX_TOKENS,
        };
        if (profile.schemaStyle === 'openai') {
          payload['response_format'] = {
            type: 'json_schema',
            json_schema: { name: 'video_analysis', schema: CLEAN_ANALYSIS_SCHEMA },
          };
        } else if (profile.schemaStyle === 'native') {
          payload['response_format'] = {
            type: 'json_schema',
            json_schema: CLEAN_ANALYSIS_SCHEMA,
          };
        }
        if (profile.disableThinking) {
          payload['chat_template_kwargs'] = { enable_thinking: false };
        }

        let result: unknown;
        try {
          result = await this.ai.run(profile.model, payload);
        } catch (err) {
          // Model unavailable, retired, vision rejected, or JSON Mode rejected: try the next fallback profile.
          lastCallError = err;
          break;
        }

        let problem: string;
        try {
          const rawJson = extractJson(result);
          const clipLongFields = attempt > 0 || profileIndex > 0;
          const candidate = coerceCandidate(rawJson, clipLongFields);
          const parsed = rawAnalysisSchema.safeParse(candidate);
          if (parsed.success) return normalizeAnalysis(parsed.data, input.vocab, durationMs);
          // Only structured validation messages (never model output) go into the next prompt.
          problem = parsed.error.issues
            .map((i) => `${i.path.join('.') || '(root)'}: ${i.message}`)
            .join('; ')
            .slice(0, 300);
        } catch {
          problem = 'the answer was not valid JSON';
        }
        sawInvalidOutput = true;
        if (attempt + 1 < profile.maxAttempts) {
          messages.push({ role: 'user', content: correctionPrompt(problem) });
        }
      }
    }

    if (sawInvalidOutput) {
      throw new AppError('validation', 'The AI analysis was not valid after retries');
    }
    throw lastCallError instanceof Error
      ? lastCallError
      : new Error('All Workers AI analysis models failed');
  }

  async embed(texts: string[]): Promise<number[][]> {
    const vectors: number[][] = [];
    for (let i = 0; i < texts.length; i += EMBED_BATCH_SIZE) {
      const batch = texts.slice(i, i + EMBED_BATCH_SIZE);
      const out = await this.ai.run(EMBED_MODEL, { text: batch });
      const data = isRecord(out) ? out['data'] : undefined;
      if (!Array.isArray(data) || data.length !== batch.length) {
        throw new Error(
          `Embedding model returned ${Array.isArray(data) ? data.length : 'no'} vectors for ${batch.length} texts`,
        );
      }
      for (const v of data) {
        if (!Array.isArray(v) || v.length !== EMBED_DIMENSIONS) {
          throw new Error(
            `Embedding must be ${EMBED_DIMENSIONS}-dimensional, got ${Array.isArray(v) ? v.length : typeof v}`,
          );
        }
        vectors.push(v as number[]);
      }
    }
    return vectors;
  }
}
