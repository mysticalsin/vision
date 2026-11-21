export const CLEAN_P95_FACTOR = 0;
export const CLEAN_P95_SLACK_MS = 0;
export const DEGRADED_P95_FACTOR = 0;
export const DEGRADED_P95_SLACK_MS = 0;

function pending(): never {
  throw new Error('not implemented');
}

export function normalizeOcrText(_text: string): string {
  return pending();
}
export function cer(_hypothesis: string, _reference: string): number {
  return pending();
}
export function wer(_hypothesis: string, _reference: string): number {
  return pending();
}
export function percentile(_values: readonly number[], _p: number): number {
  return pending();
}
export function withinLatencyBudget(
  _kind: 'clean' | 'degraded',
  _baselineP95: number,
  _upgradedP95: number,
): boolean {
  return pending();
}
