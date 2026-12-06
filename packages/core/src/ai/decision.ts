import { formatMs } from './prompts.js';
import type { Analysis, AnalysisTriage, AnalysisVocab } from './types.js';

/** Cloudflare Clef allows at most 64 questions per System One request; Kev accepts any count. */
export const DECISION_MAX_QUESTIONS = 64;
/** Explicit abstention option used for Choice questions over admin-managed taxonomies. */
export const DECISION_NONE_OPTION = '__none__';
/** Calibrated probability threshold at which a candidate org is surfaced for human review (fails closed). */
export const DECISION_CUSTOMER_THRESHOLD = 0.35;
/** Minimum choice confidence required for a decision model to override a generative taxonomy guess. */
export const DECISION_TAXONOMY_CONFIDENCE = 0.45;
/** Minimum noul probability for a use case to be suggested alongside generative output. */
export const DECISION_USE_CASE_THRESHOLD = 0.6;
/** Character cap for decision-model text state (fits Clef-flash 24k context alongside 4 frames + 64 questions). */
export const DECISION_STATE_MAX_CHARS = 36_000;
/** Character cap for Kev fine-tuning exports (~384 tokens, avoiding trainer drops in `kev-finetune/split_data.py`). */
export const KEV_TRAIN_STATE_MAX_CHARS = 1_350;

export const REVIEW_RISK_CRITERIA = [
  'Clean and anonymised: no customer names, logos, or confidential client details appear',
  'Needs reviewer check: possible customer mention, unclear brand, or ambiguous context',
  'Clear customer or confidential data: a client name, logo, or identifiable customer work appears',
] as const;

export type DecisionQuestion =
  | {
      type: 'noul';
      instructions: string;
      criteria?: { true?: string; false?: string };
    }
  | {
      type: 'choice';
      instructions: string;
      criteria: Record<string, string | null>;
    }
  | {
      type: 'score';
      instructions: string;
      criteria: string[];
    };

export type DecisionAnswer =
  | {
      type: 'noul';
      noul: number;
    }
  | {
      type: 'choice';
      choice: string;
      confidence: number;
      probabilities: Record<string, number>;
    }
  | {
      type: 'score';
      score: number;
      confidence: number;
      legend: Record<string, string>;
      probabilities: Record<string, number>;
    };

/** Clef-omni media limits (4 audio <= 8 MiB / 300s, 2 videos <= 60s, combined <= 12 MiB decoded for Worker safety). */
export const DECISION_MAX_AUDIO_CLIPS = 4;
export const DECISION_MAX_AUDIO_BYTES = 8 * 1024 * 1024;
export const DECISION_MAX_AUDIO_DURATION_MS = 300_000;
export const DECISION_MAX_VIDEO_CLIPS = 2;
export const DECISION_MAX_VIDEO_BYTES = 12 * 1024 * 1024;
export const DECISION_MAX_VIDEO_DURATION_MS = 60_000;
export const DECISION_MAX_COMBINED_MEDIA_BYTES = 12 * 1024 * 1024;

export type DecisionAudioMime = 'audio/mpeg' | 'audio/wav';
export type DecisionVideoMime = 'video/mp4' | 'video/webm';

export interface DecisionMediaClip<M extends string = DecisionAudioMime | DecisionVideoMime> {
  bytes: ArrayBuffer;
  mimeType: M;
  /** Duration in milliseconds when known (enforces Clef-omni's 300s audio / 60s video caps). */
  durationMs?: number;
}

export interface DecisionRequest {
  /** Structured or plain text evaluated once across all isolated questions. */
  state: string;
  /** Named System One questions (`noul`, `choice`, `score`), 1..64. */
  questions: Record<string, DecisionQuestion>;
  /** Optional JPEG keyframes (at most 4); used by multimodal Clef, ignored by text-only Kev. */
  images?: ArrayBuffer[];
  /** Optional MP3/WAV audio clips (at most 4, <= 300s each); used by Clef-omni, ignored by text/image-only models. */
  audio?: DecisionMediaClip<DecisionAudioMime>[];
  /** Optional MP4/WebM video clips (at most 2, <= 60s each); used by Clef-omni, ignored by text/image-only models. */
  videos?: DecisionMediaClip<DecisionVideoMime>[];
}

export interface DecisionResponse {
  model: string;
  answers: Record<string, DecisionAnswer>;
}

/** Provider-neutral System One decision model (Cloudflare Clef-omni/Clef-flash now, fine-tuned Kev or TypeSafe Jev via HTTP). */
export interface DecisionModel {
  decide(request: DecisionRequest): Promise<DecisionResponse>;
}

export interface VideoTriagePlan {
  questions: Record<string, DecisionQuestion>;
  useCaseByQuestionId: Map<string, string>;
}

export interface OrgScoringPlan {
  questions: Record<string, DecisionQuestion>;
  orgIndexByQuestionId: Map<string, number>;
}

const STATE_HEADER_OVERHEAD = 'Transcript:\n\n\nOn-screen text:\n'.length + 12;

/**
 * Formats transcript + OCR screen text into a bounded, deterministic System One state string.
 * Used identically for live inference and Kev JSONL training exports to prevent train/serve skew.
 */
export function buildDecisionState(
  transcript: string,
  screenText: readonly { ms: number; text: string }[],
  maxChars: number = DECISION_STATE_MAX_CHARS,
): string {
  const contentBudget = Math.max(0, maxChars - STATE_HEADER_OVERHEAD);
  const transcriptBudget = Math.floor(contentBudget * 0.65);
  const screenBudget = contentBudget - transcriptBudget;
  const trimmedTranscript = transcript.trim();
  const transcriptPart =
    trimmedTranscript === ''
      ? '(none)'
      : trimmedTranscript.length > transcriptBudget
        ? trimmedTranscript.slice(0, transcriptBudget)
        : trimmedTranscript;

  const screenLines: string[] = [];
  let used = 0;
  for (const line of screenText) {
    const formatted = `[${formatMs(line.ms)}] ${line.text}`;
    if (used + formatted.length + 1 > screenBudget) break;
    screenLines.push(formatted);
    used += formatted.length + 1;
  }

  return [
    'Transcript:',
    transcriptPart,
    '',
    'On-screen text:',
    screenLines.length === 0 ? '(none)' : screenLines.join('\n'),
  ].join('\n');
}

function cleanTaxonomyTerms(terms: readonly string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const term of terms) {
    const clean = term.trim();
    if (clean === '' || clean === DECISION_NONE_OPTION || seen.has(clean)) continue;
    seen.add(clean);
    out.push(clean);
  }
  return out;
}

function buildTaxonomyCriteria(
  terms: readonly string[],
  kindLabel: string,
): Record<string, string | null> {
  const criteria: Record<string, string | null> = {};
  for (const term of terms) {
    criteria[term] = null;
  }
  criteria[DECISION_NONE_OPTION] = `None of the listed ${kindLabel} values clearly fits this video`;
  return criteria;
}

/**
 * Builds the System One question set for video review triage and taxonomy classification.
 * Always keeps total questions <= 64 and populates `instructions` on every question (required by Clef).
 */
export function buildVideoTriageQuestions(vocab: AnalysisVocab): VideoTriagePlan {
  const questions: Record<string, DecisionQuestion> = {
    contains_customer_identity: {
      type: 'noul',
      instructions:
        'Does this video name, show, or visually identify an external client or customer organization (excluding technology vendors, partners, and Mantu Group entities like Mantu, Amaris, Pulsar, LittleBig Connection, or Eleven)?',
      criteria: {
        true: 'An external client or customer name, logo, or identifiable customer reference appears in speech, on-screen text, or keyframes',
        false:
          'No external customer is named or shown; content is generic, internal, or anonymised',
      },
    },
    review_risk: {
      type: 'score',
      instructions:
        'How likely is this video to require careful privacy/customer-identity review before publishing?',
      criteria: [...REVIEW_RISK_CRITERIA],
    },
  };

  const serviceLines = cleanTaxonomyTerms(vocab.serviceLines);
  if (serviceLines.length > 0) {
    questions['service_line'] = {
      type: 'choice',
      instructions: 'Which single service line best describes the work shown in this video?',
      criteria: buildTaxonomyCriteria(serviceLines, 'service line'),
    };
  }

  const offers = cleanTaxonomyTerms(vocab.offers);
  if (offers.length > 0) {
    questions['offer'] = {
      type: 'choice',
      instructions: 'Which single offer best matches this video?',
      criteria: buildTaxonomyCriteria(offers, 'offer'),
    };
  }

  const useCaseByQuestionId = new Map<string, string>();
  const useCases = cleanTaxonomyTerms(vocab.useCases);
  const remaining = DECISION_MAX_QUESTIONS - Object.keys(questions).length;
  for (let i = 0; i < Math.min(useCases.length, remaining); i++) {
    const name = useCases[i]!;
    const qid = `use_case_${i}`;
    useCaseByQuestionId.set(qid, name);
    questions[qid] = {
      type: 'noul',
      instructions: `Does this video demonstrate or describe the use case "${name}"?`,
    };
  }

  return { questions, useCaseByQuestionId };
}

/**
 * Builds one isolated yes/no (`noul`) question per candidate organisation extracted by the generative
 * model so each detection receives a real calibrated `p(is_customer)` instead of a hardcoded constant.
 */
export function buildOrgCustomerQuestions(
  organizations: readonly { name: string; source: 'speech' | 'screen' }[],
): OrgScoringPlan {
  const questions: Record<string, DecisionQuestion> = {};
  const orgIndexByQuestionId = new Map<string, number>();
  const count = Math.min(organizations.length, DECISION_MAX_QUESTIONS);
  for (let i = 0; i < count; i++) {
    const org = organizations[i]!;
    const qid = `org_${i}`;
    orgIndexByQuestionId.set(qid, i);
    questions[qid] = {
      type: 'noul',
      instructions: `In this video, is "${org.name}" (mentioned in ${org.source}) an external client or customer the work was done for, rather than a technology vendor, software tool, partner, or Mantu Group entity?`,
      criteria: {
        true: `"${org.name}" is the client or customer receiving the work`,
        false: `"${org.name}" is a vendor, software platform, partner, internal Mantu brand, or non-customer`,
      },
    };
  }
  return { questions, orgIndexByQuestionId };
}

function clampProb(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(1, Math.round(value * 1000) / 1000));
}

function riskLabelOf(score: number): NonNullable<AnalysisTriage['reviewRiskLabel']> {
  if (score < 0.67) return 'clean';
  if (score < 1.34) return 'check';
  return 'sensitive';
}

/**
 * Merges calibrated System One decision answers into a generative `Analysis`.
 * Preserves free-text title/summary/chapters while calibrating taxonomy picks, customer probabilities,
 * and reviewer risk triage.
 */
export function applyVideoDecisions(
  analysis: Analysis,
  vocab: AnalysisVocab,
  triagePlan: VideoTriagePlan,
  triageResponse: DecisionResponse | null,
  orgPlan: OrgScoringPlan | null,
  orgResponse: DecisionResponse | null,
): Analysis {
  let serviceLine = analysis.serviceLine;
  let offer = analysis.offer;
  const useCases = [...analysis.useCases];
  let triage: AnalysisTriage | undefined;

  if (triageResponse) {
    const slAnswer = triageResponse.answers['service_line'];
    if (
      slAnswer?.type === 'choice' &&
      slAnswer.choice !== DECISION_NONE_OPTION &&
      slAnswer.confidence >= DECISION_TAXONOMY_CONFIDENCE &&
      vocab.serviceLines.includes(slAnswer.choice)
    ) {
      serviceLine = slAnswer.choice;
    }

    const offerAnswer = triageResponse.answers['offer'];
    if (
      offerAnswer?.type === 'choice' &&
      offerAnswer.choice !== DECISION_NONE_OPTION &&
      offerAnswer.confidence >= DECISION_TAXONOMY_CONFIDENCE &&
      vocab.offers.includes(offerAnswer.choice)
    ) {
      offer = offerAnswer.choice;
    }

    for (const [qid, name] of triagePlan.useCaseByQuestionId) {
      const ans = triageResponse.answers[qid];
      if (
        ans?.type === 'noul' &&
        ans.noul >= DECISION_USE_CASE_THRESHOLD &&
        !useCases.includes(name)
      ) {
        useCases.push(name);
      }
    }

    const custAns = triageResponse.answers['contains_customer_identity'];
    const riskAns = triageResponse.answers['review_risk'];
    const containsCustomerProbability =
      custAns?.type === 'noul' ? clampProb(custAns.noul) : undefined;
    const reviewRisk =
      riskAns?.type === 'score' && Number.isFinite(riskAns.score)
        ? Math.max(0, Math.min(2, Math.round(riskAns.score * 100) / 100))
        : undefined;

    triage = {
      model: triageResponse.model,
      ...(containsCustomerProbability !== undefined ? { containsCustomerProbability } : {}),
      ...(reviewRisk !== undefined ? { reviewRisk, reviewRiskLabel: riskLabelOf(reviewRisk) } : {}),
      ...(slAnswer?.type === 'choice'
        ? { serviceLineConfidence: clampProb(slAnswer.confidence) }
        : {}),
      ...(offerAnswer?.type === 'choice'
        ? { offerConfidence: clampProb(offerAnswer.confidence) }
        : {}),
    };
  }

  let organizations = analysis.organizations;
  if (orgPlan && orgResponse) {
    organizations = analysis.organizations.map((org, idx) => {
      const ans = orgResponse.answers[`org_${idx}`];
      if (ans?.type !== 'noul') return org;
      const prob = clampProb(ans.noul);
      return {
        ...org,
        customerConfidence: prob,
        isLikelyCustomer: prob >= DECISION_CUSTOMER_THRESHOLD,
      };
    });
  }

  return {
    ...analysis,
    serviceLine,
    offer,
    useCases,
    organizations,
    ...(triage ? { triage } : {}),
  };
}

// ---------------------------------------------------------------- Kev JSONL training exporter

export type KevLabeledQuestion =
  | {
      type: 'noul';
      instructions: string;
      criteria?: { true?: string; false?: string };
      label: boolean;
    }
  | {
      type: 'choice';
      instructions: string;
      criteria: Record<string, string | null>;
      label: string;
    }
  | {
      type: 'score';
      instructions: string;
      criteria: string[];
      label: number;
    };

export interface KevTrainingRecord {
  state: string;
  questions: Record<string, KevLabeledQuestion>;
}

export interface ReviewedVideoSample {
  transcript: string;
  screenText: readonly { ms: number; text: string }[];
  vocab: AnalysisVocab;
  /** Published section (`customers` | `anonymised`), or null if still in review. */
  section: 'customers' | 'anonymised' | null;
  serviceLine: string | null;
  offer: string | null;
  useCases: readonly string[];
  /** Human-resolved detections (`confirmed` -> true, `dismissed` -> false). */
  resolvedDetections: readonly {
    text: string;
    source: 'speech' | 'screen';
    status: 'confirmed' | 'dismissed';
  }[];
}

/**
 * Converts one human-reviewed Vision video into a `jaredpalmer/kev` System One training record.
 * Reuses the exact production question builders so fine-tuning has zero train/serve skew.
 * Returns null if the video has no labelled outcomes yet or no text evidence for text-only Kev.
 */
export function buildKevTrainingRecord(
  sample: ReviewedVideoSample,
  maxStateChars: number = KEV_TRAIN_STATE_MAX_CHARS,
): KevTrainingRecord | null {
  if (sample.transcript.trim() === '' && sample.screenText.length === 0) return null;
  const plan = buildVideoTriageQuestions(sample.vocab);
  const questions: Record<string, KevLabeledQuestion> = {};

  if (sample.section !== null) {
    const hasCustomer = sample.section === 'customers';
    const custQ = plan.questions['contains_customer_identity'];
    if (custQ?.type === 'noul') {
      questions['contains_customer_identity'] = { ...custQ, label: hasCustomer };
    }
    const riskQ = plan.questions['review_risk'];
    if (riskQ?.type === 'score') {
      const neededCheck = sample.resolvedDetections.some((d) => d.status === 'dismissed');
      questions['review_risk'] = { ...riskQ, label: hasCustomer ? 2 : neededCheck ? 1 : 0 };
    }

    const slQ = plan.questions['service_line'];
    if (slQ?.type === 'choice') {
      const label =
        sample.serviceLine && sample.serviceLine in slQ.criteria
          ? sample.serviceLine
          : DECISION_NONE_OPTION;
      questions['service_line'] = { ...slQ, label };
    }

    const offerQ = plan.questions['offer'];
    if (offerQ?.type === 'choice') {
      const label =
        sample.offer && sample.offer in offerQ.criteria ? sample.offer : DECISION_NONE_OPTION;
      questions['offer'] = { ...offerQ, label };
    }

    const activeUseCases = new Set(sample.useCases);
    for (const [qid, name] of plan.useCaseByQuestionId) {
      const ucQ = plan.questions[qid];
      if (ucQ?.type === 'noul') {
        questions[qid] = { ...ucQ, label: activeUseCases.has(name) };
      }
    }
  }

  if (sample.resolvedDetections.length > 0) {
    const orgPlan = buildOrgCustomerQuestions(
      sample.resolvedDetections.map((d) => ({ name: d.text, source: d.source })),
    );
    for (const [qid, idx] of orgPlan.orgIndexByQuestionId) {
      if (Object.keys(questions).length >= DECISION_MAX_QUESTIONS) break;
      const orgQ = orgPlan.questions[qid];
      const det = sample.resolvedDetections[idx];
      if (orgQ?.type === 'noul' && det) {
        questions[qid] = { ...orgQ, label: det.status === 'confirmed' };
      }
    }
  }

  if (Object.keys(questions).length === 0) return null;
  return {
    state: buildDecisionState(sample.transcript, sample.screenText, maxStateChars),
    questions,
  };
}

/** Serializes Kev training records as newline-delimited JSON (`train.jsonl` / `kev-finetune` input). */
export function formatKevJsonl(records: readonly KevTrainingRecord[]): string {
  if (records.length === 0) return '';
  return records.map((r) => JSON.stringify(r)).join('\n') + '\n';
}
