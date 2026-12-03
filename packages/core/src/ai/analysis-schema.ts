import '../zod-jitless.js';
import { z } from 'zod';
import { clipFilename } from '../knowledge/filename.js';
import { TERM_NAME_MAX } from '../schemas/taxonomy.js';
import type { Analysis, AnalysisVocab, NewTermKind } from './types.js';

export const SUMMARY_MAX = 600;
export const TITLE_MAX = 200;
/** The editor saves at most this many chapters (`PatchAnalysisBody`). */
export const ANALYSIS_CHAPTER_MAX = 60;
/** A chapter title an edit can save (`PatchAnalysisBody`). */
export const CHAPTER_TITLE_MAX = 120;

/** Keep tab and line breaks. Drop other control and format characters, including bidi marks. */
function plainProse(value: string): string {
  return value.replace(/[\p{Cc}\p{Cf}]/gu, (char) =>
    char === '\t' || char === '\n' || char === '\r' ? char : '',
  );
}

/** Drop control and format characters, including bidi marks, from a heading or label. */
function plainHeading(value: string): string {
  return value.replace(/[\p{Cc}\p{Cf}]/gu, '').trim();
}

/** What the model is asked to return, validated before anything is trusted. */
export const rawAnalysisSchema = z.object({
  title: z.string().trim().min(1).max(TITLE_MAX),
  summary: z.string().trim().min(1).max(SUMMARY_MAX),
  chapters: z.array(
    z.object({ startMs: z.number().int().min(0), title: z.string().trim().min(1).max(200) }),
  ),
  language: z.string().trim().min(2).max(8),
  serviceLine: z.string().trim().min(1).nullable(),
  offer: z.string().trim().min(1).nullable(),
  useCases: z.array(z.string().trim().min(1)),
  organizations: z.array(
    z.object({
      name: z.string().trim().min(1).max(200),
      source: z.enum(['speech', 'screen']),
      ms: z.number().int().min(0),
      isLikelyCustomer: z.boolean(),
    }),
  ),
});
export type RawAnalysis = z.infer<typeof rawAnalysisSchema>;

/** JSON Schema form of `rawAnalysisSchema`, sent to the model as the structured-output schema. */
export const analysisJsonSchema = z.toJSONSchema(rawAnalysisSchema) as Record<string, unknown>;

/** Exact match first, then trimmed/case-insensitive; resolves to the canonical vocab value. */
function matchVocab(value: string, allowed: string[]): string | undefined {
  if (allowed.includes(value)) return value;
  const wanted = value.trim().toLowerCase();
  return allowed.find((a) => a.trim().toLowerCase() === wanted);
}

/**
 * Turns the model's validated answer into an `Analysis`: vocab values that are not in the vocabulary become
 * null (or are dropped from `useCases`) and are reported in `newTermSuggestions`; chapters are sorted, deduped
 * by start, clipped to the video, and kept to the first 60 (what an edit can save); organisations are merged case-insensitively keeping the earliest mention (customer flag: any duplicate).
 */
export function normalizeAnalysis(
  raw: RawAnalysis,
  vocab: AnalysisVocab,
  durationMs: number,
): Analysis {
  const suggestions: Analysis['newTermSuggestions'] = [];
  const suggest = (kind: NewTermKind, name: string) => {
    const clipped = clipFilename(name.trim(), TERM_NAME_MAX);
    if (clipped === '') return;
    if (
      !suggestions.some((s) => s.kind === kind && s.name.toLowerCase() === clipped.toLowerCase())
    ) {
      suggestions.push({ kind, name: clipped });
    }
  };

  const pickOne = (value: string | null, allowed: string[], kind: NewTermKind): string | null => {
    if (value === null) return null;
    const match = matchVocab(value, allowed);
    if (match === undefined) suggest(kind, value);
    return match ?? null;
  };

  const serviceLine = pickOne(raw.serviceLine, vocab.serviceLines, 'service_line');
  const offer = pickOne(raw.offer, vocab.offers, 'offer');

  const useCases: string[] = [];
  for (const u of raw.useCases) {
    const match = matchVocab(u, vocab.useCases);
    if (match === undefined) suggest('use_case', u);
    else if (!useCases.includes(match)) useCases.push(match);
  }

  const chapters: Analysis['chapters'] = [];
  for (const c of [...raw.chapters].sort((a, b) => a.startMs - b.startMs)) {
    if (c.startMs < 0 || c.startMs > durationMs) continue;
    if (chapters.some((x) => x.startMs === c.startMs)) continue;
    if (chapters.length >= ANALYSIS_CHAPTER_MAX) break;
    const title = clipFilename(plainHeading(c.title), CHAPTER_TITLE_MAX);
    if (title === '') continue;
    chapters.push({ startMs: c.startMs, title });
  }

  const organizations: Analysis['organizations'] = [];
  for (const o of [...raw.organizations].sort((a, b) => a.ms - b.ms)) {
    const name = plainHeading(o.name);
    if (name === '') continue;
    const seen = organizations.find((x) => x.name.toLowerCase() === name.toLowerCase());
    // Earliest mention wins; customer detection fails closed (any duplicate flagged as customer counts).
    if (seen) seen.isLikelyCustomer ||= o.isLikelyCustomer;
    else organizations.push({ ...o, name });
  }

  return {
    title: plainHeading(raw.title),
    summary: plainProse(raw.summary),
    chapters,
    language: raw.language.toLowerCase(),
    serviceLine,
    offer,
    useCases,
    newTermSuggestions: suggestions,
    organizations,
  };
}
