/**
 * GLM-OCR does not return a confidence. These signals replace that fact.
 * A log-prob cutoff is not applied. That number is OPEN (owner).
 */

import { collapseOcrText } from './ocr-score.js';

const PROMPTS = new Set(['Text Recognition:', 'Table Recognition:']);

export interface GlmSignals {
  repeatLoops: number;
  invented: boolean;
  /** Null when the runtime does not expose selected-token log-probs. */
  meanLogprob: number | null;
}

/** Prompt echo or a leaked special token. Empty text is a miss, not an invention. */
export function glmInvented(text: string): boolean {
  const collapsed = collapseOcrText(text);
  if (PROMPTS.has(collapsed)) return true;
  return text.includes('<|') || collapsed.includes('<|');
}

/** Low when a repeat loop or invented text is present. meanLogprob is not compared. */
export function glmPageLow(signals: GlmSignals): boolean {
  return signals.repeatLoops > 0 || signals.invented;
}
