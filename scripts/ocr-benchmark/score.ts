/**
 * Synthetic CER and WER. The headed run is for a browser on a desk machine.
 * This file does not download a model and does not start that run from Node.
 */
import { glmBeatsTesseract, type OcrBenchmarkScores } from '@vision/core';

export interface SyntheticDocument {
  id: string;
  language: string;
  text: string;
}

export interface OcrRates {
  cer: number;
  wer: number;
}

export interface BenchmarkReport {
  glm: OcrRates;
  tesseract: OcrRates;
  glmBeatsTesseract: boolean;
}

export type SyntheticReader = (doc: SyntheticDocument) => Promise<string>;

export { glmBeatsTesseract };

/** Four short pages. Each contains "the" so a swapped spelling moves the rate. */
export function syntheticDocuments(): SyntheticDocument[] {
  return [
    {
      id: 'harbour',
      language: 'en',
      text: 'The harbour note records the tide and the berth for the morning watch.',
    },
    {
      id: 'invoice',
      language: 'en',
      text: 'The invoice lists the crate count and the seal number for the quay.',
    },
    {
      id: 'minutes',
      language: 'en',
      text: 'The minutes say the committee approved the berth plan and the budget.',
    },
    {
      id: 'label',
      language: 'en',
      text: 'The label names the lot and the date the pallet left the warehouse.',
    },
  ];
}

function normalise(value: string): string {
  return value.normalize('NFC').replace(/\s+/g, ' ').trim();
}

function editDistance(left: readonly string[], right: readonly string[]): number {
  const cols = right.length + 1;
  const prev = new Array<number>(cols);
  const next = new Array<number>(cols);
  for (let col = 0; col < cols; col += 1) prev[col] = col;
  for (let row = 1; row <= left.length; row += 1) {
    next[0] = row;
    const leftItem = left[row - 1] ?? '';
    for (let col = 1; col < cols; col += 1) {
      const cost = leftItem === (right[col - 1] ?? '') ? 0 : 1;
      const del = (prev[col] ?? 0) + 1;
      const ins = (next[col - 1] ?? 0) + 1;
      const sub = (prev[col - 1] ?? 0) + cost;
      next[col] = Math.min(del, ins, sub);
    }
    for (let col = 0; col < cols; col += 1) prev[col] = next[col] ?? 0;
  }
  return prev[cols - 1] ?? 0;
}

function rate(distance: number, length: number): number {
  if (length === 0) return distance === 0 ? 0 : 1;
  return distance / length;
}

/** Hypothesis first, reference second. Whitespace is collapsed before the count. */
export function characterErrorRate(hypothesis: string, reference: string): number {
  const hyp = [...normalise(hypothesis)];
  const ref = [...normalise(reference)];
  return rate(editDistance(hyp, ref), ref.length);
}

export function wordErrorRate(hypothesis: string, reference: string): number {
  const hypText = normalise(hypothesis);
  const refText = normalise(reference);
  const hyp = hypText === '' ? [] : hypText.split(' ');
  const ref = refText === '' ? [] : refText.split(' ');
  return rate(editDistance(hyp, ref), ref.length);
}

async function microAverage(
  docs: readonly SyntheticDocument[],
  read: SyntheticReader,
): Promise<OcrRates> {
  let charDistance = 0;
  let charLength = 0;
  let wordDistance = 0;
  let wordLength = 0;
  for (const doc of docs) {
    const hypText = normalise(await read(doc));
    const refText = normalise(doc.text);
    const hypChars = [...hypText];
    const refChars = [...refText];
    charDistance += editDistance(hypChars, refChars);
    charLength += refChars.length;
    const hypWords = hypText === '' ? [] : hypText.split(' ');
    const refWords = refText === '' ? [] : refText.split(' ');
    wordDistance += editDistance(hypWords, refWords);
    wordLength += refWords.length;
  }
  return { cer: rate(charDistance, charLength), wer: rate(wordDistance, wordLength) };
}

/** Compares two injected readers. Neither reader is a model download. */
export async function runBenchmark(
  docs: readonly SyntheticDocument[],
  readers: { glm: SyntheticReader; tesseract: SyntheticReader },
): Promise<BenchmarkReport> {
  const glm = await microAverage(docs, readers.glm);
  const tesseract = await microAverage(docs, readers.tesseract);
  const scores: OcrBenchmarkScores = { glm, tesseract };
  return { glm, tesseract, glmBeatsTesseract: glmBeatsTesseract(scores) };
}

/**
 * The desk run opens the knowledge page in a headed browser, with the models
 * already on this origin, and calls {@link runBenchmark} with the two readers.
 * Node has no document, so this function refuses.
 */
export async function runHeadedBenchmark(): Promise<BenchmarkReport> {
  if (typeof document === 'undefined') {
    throw new Error('Run this in a headed browser. This process has no document.');
  }
  throw new Error('Start the headed browser run from the knowledge page.');
}
