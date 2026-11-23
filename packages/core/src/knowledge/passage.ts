import { SNIPPET_LENGTH } from '../search.js';

/**
 * Where a query sits inside a chunk. `text.slice(start, end)` is the passage, indexes included,
 * so a later check can quote that span and compare it with the stored chunk.
 * With no term, the passage is the start of the chunk, at most {@link SNIPPET_LENGTH} characters.
 */
export function passageSpan(
  text: string,
  terms: readonly string[],
): { start: number; end: number } {
  if (text.length === 0) return { start: 0, end: 0 };
  const lower = text.toLowerCase();
  let at = -1;
  let termLength = 0;
  for (const term of terms) {
    if (term === '') continue;
    const found = lower.indexOf(term.toLowerCase());
    if (found !== -1 && (at === -1 || found < at)) {
      at = found;
      termLength = term.length;
    }
  }
  if (at === -1) return { start: 0, end: Math.min(text.length, SNIPPET_LENGTH) };

  const room = Math.min(SNIPPET_LENGTH, text.length);
  let start = Math.max(0, Math.min(at, text.length - room));
  let end = Math.min(text.length, start + room);
  if (end < at + termLength) end = Math.min(text.length, at + termLength);
  if (at < start) start = at;
  return { start, end };
}
