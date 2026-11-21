import type { Gray, PrepareResult } from './types';

function pending(): never {
  throw new Error('not implemented');
}

export function resetPipelineBytes(): void {
  pending();
}
export function notePipelineBytes(_bytes: number): void {
  pending();
}
export function pipelineBytes(): number {
  return pending();
}
export function prepareGray(_src: Gray, _options?: { sourceDpi?: number }): PrepareResult {
  return pending();
}
