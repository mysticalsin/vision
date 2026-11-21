import type { LayoutPage, LineBox, PageText, PlacedWord } from './types';
import type { Gray } from './types';

function pending(): never {
  throw new Error('not implemented');
}

export function clampBox(
  _box: readonly [number, number, number, number],
): [number, number, number, number] {
  return pending();
}
export function groupWords(_words: readonly PlacedWord[], _width?: number): LineBox[] {
  return pending();
}
export function dehyphenateLines(_lines: readonly string[]): { lines: string[]; changed: boolean } {
  return pending();
}
export function mergeLines(_lines: readonly string[]): string[] {
  return pending();
}
export function assembleLayout(_words: readonly PlacedWord[], _width: number, _height: number): LayoutPage {
  return pending();
}
export interface Rulings {
  readonly horizontal: readonly number[];
  readonly vertical: readonly number[];
}
export function findRulingLines(_src: Gray): Rulings {
  return pending();
}
export function reconstructTable(_words: readonly PlacedWord[], _rulings: Rulings): string | null {
  return pending();
}
export function dropRepeatedHeader(_previous: string, _next: string, _maxRows?: number): string {
  return pending();
}
export function joinPages(_pages: readonly PageText[]): string {
  return pending();
}
export interface RetryPlan {
  readonly psm: number;
  readonly scale: number;
}
export function retryPlan(_input: { confidence: number; attempt: number; psm: number }): RetryPlan | null {
  return pending();
}
