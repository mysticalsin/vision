import { DECISION_CUSTOMER_THRESHOLD } from '../ai/decision.js';
import type { Analysis } from '../ai/types.js';
import { buildNameIndex, findMatches } from './match.js';
import type { Customer } from './match.js';
import { normalizeOrg } from './normalize.js';

export type { Customer } from './match.js';

export interface Detection {
  /** The text as seen (transcript/screen span, or the organisation name the LLM returned). */
  text: string;
  /** normalizeOrg of `text`. */
  normalized: string;
  matchedCustomerId: string | null;
  source: 'speech' | 'screen' | 'llm';
  ms: number;
  /** Keyframe the text was seen on; null for speech and LLM detections with no frame. */
  frameKey: string | null;
  confidence: number;
}

export interface DetectInput {
  transcript: { startMs: number; text: string }[];
  screen: { ms: number; text: string; frameKey: string }[];
  llmOrgs: Analysis['organizations'];
  customers: Customer[];
  /** Already-normalized names that are not customers (vendors, tools). Normalized again here, so raw input is safe. */
  ignored: string[];
}

/** Confidence given to organisations the LLM flagged as likely customers. */
const LLM_CONFIDENCE = 0.7;

/**
 * Finds every place a video may name a customer. Fails closed: anything uncertain is reported, with a lower
 * confidence, rather than dropped. The `ignored` list only suppresses detections that match no known customer:
 * a known customer is always reported.
 */
export function detectCustomers(input: DetectInput): Detection[] {
  const index = buildNameIndex(input.customers);
  const ignored = new Set(input.ignored.map(normalizeOrg).filter((s) => s !== ''));
  const found: Detection[] = [];

  const addHits = (
    text: string,
    source: 'speech' | 'screen',
    ms: number,
    frameKey: string | null,
  ) => {
    for (const hit of findMatches(text, index)) {
      found.push({
        text: hit.text,
        normalized: hit.normalized,
        matchedCustomerId: hit.customerId,
        source,
        ms,
        frameKey,
        confidence: hit.confidence,
      });
    }
  };
  for (const seg of input.transcript) addHits(seg.text, 'speech', seg.startMs, null);
  for (const s of input.screen) addHits(s.text, 'screen', s.ms, s.frameKey);

  for (const org of input.llmOrgs) {
    const normalized = normalizeOrg(org.name);
    if (normalized === '') continue;
    const calibrated =
      org.customerConfidence !== undefined && Number.isFinite(org.customerConfidence)
        ? Math.max(0, Math.min(1, org.customerConfidence))
        : undefined;
    const confidence = calibrated ?? LLM_CONFIDENCE;
    const hits = findMatches(org.name, index);
    // A known customer is a customer whatever the LLM thinks.
    for (const hit of hits) {
      found.push({
        text: org.name,
        normalized,
        matchedCustomerId: hit.customerId,
        source: 'llm',
        ms: org.ms,
        frameKey: null,
        confidence: Math.max(LLM_CONFIDENCE, confidence),
      });
    }
    const likelyCustomer =
      calibrated !== undefined ? calibrated >= DECISION_CUSTOMER_THRESHOLD : org.isLikelyCustomer;
    if (hits.length === 0 && likelyCustomer && !ignored.has(normalized)) {
      found.push({
        text: org.name,
        normalized,
        matchedCustomerId: null,
        source: 'llm',
        ms: org.ms,
        frameKey: null,
        confidence,
      });
    }
  }

  return dedupe(found, input.customers);
}

/** One detection per customer (or per unmatched name): earliest ms, highest confidence, a frameKey if any has one. */
function dedupe(found: readonly Detection[], customers: readonly Customer[]): Detection[] {
  const customerKey = new Map(customers.map((c) => [c.id, normalizeOrg(c.name) || c.id]));
  interface Group {
    kept: Detection;
    confidence: number;
    frame: { ms: number; key: string } | null;
  }
  const groups = new Map<string, Group>();
  for (const d of found) {
    const key =
      d.matchedCustomerId === null
        ? `n\u0000${d.normalized}`
        : `c\u0000${customerKey.get(d.matchedCustomerId) ?? d.matchedCustomerId}\u0000${d.matchedCustomerId}`;
    const g = groups.get(key);
    const frame = d.frameKey === null ? null : { ms: d.ms, key: d.frameKey };
    if (!g) {
      groups.set(key, { kept: d, confidence: d.confidence, frame });
      continue;
    }
    if (d.ms < g.kept.ms) g.kept = d;
    g.confidence = Math.max(g.confidence, d.confidence);
    if (frame && (!g.frame || frame.ms < g.frame.ms)) g.frame = frame;
  }
  return [...groups.values()]
    .map(({ kept, confidence, frame }) => ({
      ...kept,
      frameKey: kept.frameKey ?? frame?.key ?? null,
      confidence,
    }))
    .sort((a, b) => a.ms - b.ms);
}

export interface Mention {
  /** The chunk it was seen in: spoken (transcript) or on screen (OCR). */
  source: 'speech' | 'screen';
  startMs: number;
  text: string;
  normalized: string;
  confidence: number;
}

/**
 * Where already-processed text names `customer`, for a customer or alias added after the video was processed.
 * Reads stored transcript and OCR chunks only (no AI is run) and applies the same matching as `detectCustomers`.
 * Returns the earliest mention, or null.
 */
export function findCustomerMention(
  customer: Customer,
  chunks: readonly { kind: string; startMs: number | null; text: string }[],
): Mention | null {
  const index = buildNameIndex([customer]);
  let first: Mention | null = null;
  for (const chunk of chunks) {
    if (chunk.kind !== 'transcript' && chunk.kind !== 'ocr') continue;
    const [hit] = findMatches(chunk.text, index);
    if (!hit) continue;
    const startMs = chunk.startMs ?? 0;
    if (first === null || startMs < first.startMs) {
      first = {
        source: chunk.kind === 'ocr' ? 'screen' : 'speech',
        startMs,
        text: hit.text,
        normalized: hit.normalized,
        confidence: hit.confidence,
      };
    }
  }
  return first;
}
