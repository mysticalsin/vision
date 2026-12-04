/**
 * Character and word error against a known string.
 * Whitespace runs count as one space, so a line break is not an error by itself.
 */

/** Clean page p95 may exceed the baseline by this factor, plus the slack below. */
export const CLEAN_P95_FACTOR = 1.15;

/** Milliseconds of decode and measurement that a fast page is allowed. */
export const CLEAN_P95_SLACK_MS = 750;

/** A degraded page may deskew, upscale, and retry once. */
export const DEGRADED_P95_FACTOR = 3;

export const DEGRADED_P95_SLACK_MS = 1000;

export function normalizeOcrText(text: string): string {
  return text.normalize('NFC').replace(/\s+/g, ' ').trim();
}

function levenshtein(left: readonly string[], right: readonly string[]): number {
  const rows = left.length + 1;
  const cols = right.length + 1;
  const prev = new Uint32Array(cols);
  const curr = new Uint32Array(cols);
  for (let col = 0; col < cols; col += 1) prev[col] = col;
  for (let row = 1; row < rows; row += 1) {
    curr[0] = row;
    for (let col = 1; col < cols; col += 1) {
      const cost = left[row - 1] === right[col - 1] ? 0 : 1;
      curr[col] = Math.min(
        (curr[col - 1] ?? 0) + 1,
        (prev[col] ?? 0) + 1,
        (prev[col - 1] ?? 0) + cost,
      );
    }
    prev.set(curr);
  }
  return prev[cols - 1] ?? 0;
}

/** Insertions, deletions, and substitutions, divided by the reference length. */
export function cer(hypothesis: string, reference: string): number {
  const left = [...normalizeOcrText(hypothesis)];
  const right = [...normalizeOcrText(reference)];
  if (right.length === 0) return left.length === 0 ? 0 : 1;
  return levenshtein(left, right) / right.length;
}

export function wer(hypothesis: string, reference: string): number {
  const left = normalizeOcrText(hypothesis)
    .split(' ')
    .filter((word) => word !== '');
  const right = normalizeOcrText(reference)
    .split(' ')
    .filter((word) => word !== '');
  if (right.length === 0) return left.length === 0 ? 0 : 1;
  return levenshtein(left, right) / right.length;
}

/** Nearest rank. An empty sample is 0. */
export function percentile(values: readonly number[], p: number): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil(p * sorted.length) - 1));
  return sorted[index] ?? 0;
}

export function withinLatencyBudget(
  kind: 'clean' | 'degraded',
  baselineP95: number,
  upgradedP95: number,
): boolean {
  const factor = kind === 'clean' ? CLEAN_P95_FACTOR : DEGRADED_P95_FACTOR;
  const slack = kind === 'clean' ? CLEAN_P95_SLACK_MS : DEGRADED_P95_SLACK_MS;
  return upgradedP95 <= baselineP95 * factor + slack;
}
