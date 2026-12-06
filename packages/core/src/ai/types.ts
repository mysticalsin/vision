/** Provider-neutral AI types. Adapters (Workers AI now, Azure OpenAI later) implement the `Ai` port in ports.ts. */

export interface TranscriptSegment {
  startMs: number;
  endMs: number;
  text: string;
}

export interface Transcription {
  /** ISO 639-1 code, or `und` when no speech was found. */
  language: string;
  segments: TranscriptSegment[];
}

/** The admin-managed taxonomy the analysis may choose from. Values must be picked exactly or left null. */
export interface AnalysisVocab {
  serviceLines: string[];
  offers: string[];
  useCases: string[];
}

export interface AnalyzeInput {
  /** One `[mm:ss] text` line per transcript segment. */
  transcript: string;
  /** On-screen text (OCR) with the time it was seen. */
  screenText: { ms: number; text: string }[];
  /** Keyframes, at most 4. */
  frames: { ms: number; jpeg: ArrayBuffer }[];
  vocab: AnalysisVocab;
  /**
   * Video length. Chapters starting after it are dropped. When omitted, the adapter falls back to the latest
   * time found in the transcript, screen text and frames, so callers should pass it.
   */
  durationMs?: number;
}

export type NewTermKind = 'service_line' | 'offer' | 'use_case';

export interface AnalysisTriage {
  /** Decision model identifier (e.g., `@cf/cloudflare/clef-flash` or `kev-latest`). */
  model: string;
  /** Calibrated probability (0..1) that the video names or shows an external customer. */
  containsCustomerProbability?: number;
  /** Probability-weighted review risk score (0 = clean, 1 = needs check, 2 = clear customer/confidential). */
  reviewRisk?: number;
  reviewRiskLabel?: 'clean' | 'check' | 'sensitive';
  serviceLineConfidence?: number;
  offerConfidence?: number;
}

export interface Analysis {
  /** At most 200 characters. */
  title: string;
  /** At most 600 characters. */
  summary: string;
  /** Sorted by start, one per start time, every start within the video. */
  chapters: { startMs: number; title: string }[];
  /** ISO 639-1 code (`en`, `fr`, ...). */
  language: string;
  serviceLine: string | null;
  offer: string | null;
  useCases: string[];
  /** Taxonomy values the model proposed that are not in the vocabulary (for admin review). */
  newTermSuggestions: { kind: NewTermKind; name: string }[];
  /** Each distinct organisation with its earliest mention. */
  organizations: {
    name: string;
    source: 'speech' | 'screen';
    ms: number;
    isLikelyCustomer: boolean;
    /** Calibrated probability (0..1) from a System One decision model, when available. */
    customerConfidence?: number;
  }[];
  /** Calibrated triage metadata from a System One decision model, when available. */
  triage?: AnalysisTriage;
}
