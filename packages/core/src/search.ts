/** Pure helpers for hybrid search: query tokenising for FTS5, rank fusion and snippets. */

/** Reciprocal Rank Fusion constant (Cormack et al.); 60 is the value the literature and most engines use. */
export const RRF_K = 60;
export const SNIPPET_LENGTH = 200;

/** The lower-cased runs of letters and digits (any script) in `q`: no operator, quote or wildcard survives. */
export function tokenizeQuery(q: string): string[] {
  return q.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
}

/**
 * An FTS5 MATCH expression for `q`: every token quoted (so `OR`, `NEAR` and `-` are plain words), joined by
 * spaces (AND), prefix matching on the last token only (search-as-you-type). Null when `q` has no token.
 * User input never reaches MATCH any other way.
 */
export function ftsMatchQuery(q: string): string | null {
  const tokens = tokenizeQuery(q);
  if (tokens.length === 0) return null;
  return tokens.map((t, i) => (i === tokens.length - 1 ? `"${t}"*` : `"${t}"`)).join(' ');
}

/**
 * Reciprocal Rank Fusion: each id scores the sum of `1 / (k + rank)` (rank from 1) over the lists that contain it.
 * Best first; ties by id so the order is stable. An id repeated inside one list counts once, at its best rank.
 */
export function rrfMerge(
  lists: readonly (readonly string[])[],
  k: number = RRF_K,
): { id: string; score: number }[] {
  const scores = new Map<string, number>();
  for (const list of lists) {
    const seen = new Set<string>();
    list.forEach((id, index) => {
      if (seen.has(id)) return;
      seen.add(id);
      scores.set(id, (scores.get(id) ?? 0) + 1 / (k + index + 1));
    });
  }
  return [...scores]
    .map(([id, score]) => ({ id, score }))
    .sort((a, b) => b.score - a.score || a.id.localeCompare(b.id));
}

/** A window of `text` that does not start or end in the middle of a surrogate pair. */
function clipWindow(text: string, start: number, end: number): string {
  let from = start;
  let to = end;
  const atStart = text.charCodeAt(from);
  if (from > 0 && atStart >= 0xdc00 && atStart <= 0xdfff) from += 1;
  const beforeEnd = text.charCodeAt(to - 1);
  if (to < text.length && beforeEnd >= 0xd800 && beforeEnd <= 0xdbff) to -= 1;
  return text.slice(from, to);
}

/**
 * At most `SNIPPET_LENGTH` characters of `text` around the first occurrence of any of `terms` (case-insensitive),
 * with `…` where text was cut. Without a match, the start of the text.
 */
export function snippetAround(text: string, terms: readonly string[]): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  if (flat.length <= SNIPPET_LENGTH) return flat;
  const lower = flat.toLowerCase();
  let at = -1;
  for (const term of terms) {
    const i = term === '' ? -1 : lower.indexOf(term.toLowerCase());
    if (i !== -1 && (at === -1 || i < at)) at = i;
  }
  if (at === -1) return `${clipWindow(flat, 0, SNIPPET_LENGTH - 1).trimEnd()}…`;

  // Leave room for the two cut markers, then centre the window on the match.
  const room = SNIPPET_LENGTH - 2;
  const start = Math.max(0, Math.min(at - Math.floor(room / 3), flat.length - room));
  const end = Math.min(flat.length, start + room);
  return `${start > 0 ? '…' : ''}${clipWindow(flat, start, end).trim()}${end < flat.length ? '…' : ''}`;
}
