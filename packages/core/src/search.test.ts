import { describe, expect, it } from 'vitest';
import { ftsMatchQuery, rrfMerge, snippetAround, tokenizeQuery } from './search.js';

describe('tokenizeQuery', () => {
  it('splits on anything but letters and digits, Unicode-aware, lower-cased', () => {
    expect(tokenizeQuery('Invoice-matching, démo 2026!')).toEqual([
      'invoice',
      'matching',
      'démo',
      '2026',
    ]);
    expect(tokenizeQuery('  ')).toEqual([]);
    expect(tokenizeQuery('"NEAR(a b)" OR * -x')).toEqual(['near', 'a', 'b', 'or', 'x']);
  });
});

describe('ftsMatchQuery', () => {
  it('quotes every term, ANDs them and prefix-matches only the last', () => {
    expect(ftsMatchQuery('invoice matching')).toBe('"invoice" "matching"*');
    expect(ftsMatchQuery('inv')).toBe('"inv"*');
  });

  it('never passes raw FTS syntax through', () => {
    expect(ftsMatchQuery('a" OR "b')).toBe('"a" "or" "b"*');
    expect(ftsMatchQuery('NOT * (x)')).toBe('"not" "x"*');
  });

  it('is null when there is nothing to match', () => {
    expect(ftsMatchQuery('"*" -- ()')).toBeNull();
  });
});

describe('rrfMerge', () => {
  it('sums 1/(60 + rank) over the lists, best first', () => {
    const merged = rrfMerge([
      ['a', 'b', 'c'],
      ['b', 'a'],
    ]);
    expect(merged.map((m) => m.id)).toEqual(['a', 'b', 'c']);
    expect(merged[0]?.score).toBeCloseTo(1 / 61 + 1 / 62);
    expect(merged[1]?.score).toBeCloseTo(1 / 62 + 1 / 61);
    expect(merged[2]?.score).toBeCloseTo(1 / 63);
  });

  it('ranks an id found by both lists above one found by a single list at rank 1', () => {
    const merged = rrfMerge([
      ['x', 'both'],
      ['y', 'both'],
    ]);
    expect(merged[0]?.id).toBe('both');
  });

  it('breaks ties by id and ignores a repeated id inside one list', () => {
    expect(rrfMerge([['b'], ['a']]).map((m) => m.id)).toEqual(['a', 'b']);
    expect(rrfMerge([['a', 'a']])).toEqual([{ id: 'a', score: 1 / 61 }]);
    expect(rrfMerge([])).toEqual([]);
  });
});

describe('snippetAround', () => {
  it('returns short text unchanged', () => {
    expect(snippetAround('hello world', ['world'])).toBe('hello world');
  });

  it('centres on the first match and marks the cuts', () => {
    const text = `${'a '.repeat(300)}invoice${' b'.repeat(300)}`;
    const snippet = snippetAround(text, ['invoice']);
    expect(snippet.length).toBeLessThanOrEqual(200);
    expect(snippet).toContain('invoice');
    expect(snippet.startsWith('…')).toBe(true);
    expect(snippet.endsWith('…')).toBe(true);
  });

  it('matches case-insensitively and falls back to the start without a match', () => {
    const long = 'Start of the text. ' + 'x'.repeat(400);
    expect(snippetAround(`${'z'.repeat(300)} INVOICE tail`, ['invoice'])).toContain('INVOICE');
    const fallback = snippetAround(long, ['nothing']);
    expect(fallback.length).toBeLessThanOrEqual(200);
    expect(fallback.startsWith('Start of the text.')).toBe(true);
    expect(fallback.endsWith('…')).toBe(true);
    expect(snippetAround(long, [])).toBe(fallback);
  });

  it('does not cut an emoji in half at the end of a snippet', () => {
    const film = '\uD83C\uDFAC';
    const snippet = snippetAround('a'.repeat(198) + film + 'b'.repeat(50), []);
    const body = snippet.endsWith('…') ? snippet.slice(0, -1) : snippet;
    const last = body.charCodeAt(body.length - 1);
    expect(last < 0xd800 || last > 0xdbff).toBe(true);
  });
});
