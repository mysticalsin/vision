import { describe, expect, it } from 'vitest';
import { analysisJsonSchema, normalizeAnalysis, rawAnalysisSchema } from './analysis-schema.js';

const vocab = {
  serviceLines: ['Data & AI', 'Cloud'],
  offers: ['AI Readiness'],
  useCases: ['Invoice matching', 'Forecasting'],
};

function raw(overrides: Record<string, unknown> = {}) {
  return {
    title: 'Invoice automation demo',
    summary: 'A short demo.',
    chapters: [{ startMs: 0, title: 'Intro' }],
    language: 'en',
    serviceLine: 'Data & AI',
    offer: null,
    useCases: [],
    organizations: [],
    ...overrides,
  };
}

describe('rawAnalysisSchema', () => {
  it('accepts a valid analysis', () => {
    expect(rawAnalysisSchema.safeParse(raw()).success).toBe(true);
  });

  it('rejects chapters with negative ms', () => {
    expect(
      rawAnalysisSchema.safeParse(raw({ chapters: [{ startMs: -1, title: 'x' }] })).success,
    ).toBe(false);
  });

  it('drops bidi marks from a summary and keeps line breaks', () => {
    const parsed = rawAnalysisSchema.parse(raw({ summary: 'See\u202e the point\nNext' }));
    const analysis = normalizeAnalysis(parsed, vocab, 60_000);
    expect(analysis.summary).toBe('See the point\nNext');
  });

  it('rejects a summary over 600 characters and accepts exactly 600', () => {
    expect(rawAnalysisSchema.safeParse(raw({ summary: 'a'.repeat(601) })).success).toBe(false);
    expect(rawAnalysisSchema.safeParse(raw({ summary: 'a'.repeat(600) })).success).toBe(true);
  });

  it('rejects a title over 200 characters', () => {
    expect(rawAnalysisSchema.safeParse(raw({ title: 't'.repeat(201) })).success).toBe(false);
  });

  it('exposes a JSON schema for structured output', () => {
    expect(analysisJsonSchema).toMatchObject({ type: 'object' });
  });
});

describe('normalizeAnalysis duplicates', () => {
  it('flags a merged organisation as customer when any duplicate is', () => {
    const out = normalizeAnalysis(
      rawAnalysisSchema.parse(
        raw({
          organizations: [
            { name: 'Acme', source: 'screen', ms: 1000, isLikelyCustomer: false },
            { name: 'ACME', source: 'speech', ms: 8000, isLikelyCustomer: true },
          ],
        }),
      ),
      vocab,
      60_000,
    );
    expect(out.organizations).toEqual([
      { name: 'Acme', source: 'screen', ms: 1000, isLikelyCustomer: true },
    ]);
  });

  it('drops bidi marks from an organisation name', () => {
    const out = normalizeAnalysis(
      rawAnalysisSchema.parse(
        raw({
          organizations: [
            { name: 'Acme\u202e', source: 'screen', ms: 1000, isLikelyCustomer: true },
          ],
        }),
      ),
      vocab,
      60_000,
    );
    expect(out.organizations[0]?.name).toBe('Acme');
  });
});

describe('normalizeAnalysis', () => {
  const parse = (o: Record<string, unknown> = {}) => rawAnalysisSchema.parse(raw(o));

  it('keeps vocab values that match exactly', () => {
    const out = normalizeAnalysis(
      parse({ serviceLine: 'Cloud', offer: 'AI Readiness', useCases: ['Forecasting'] }),
      vocab,
      60_000,
    );
    expect(out).toMatchObject({
      serviceLine: 'Cloud',
      offer: 'AI Readiness',
      useCases: ['Forecasting'],
      newTermSuggestions: [],
    });
  });

  it('coerces unknown vocab values to null and moves them to newTermSuggestions', () => {
    const out = normalizeAnalysis(
      parse({
        serviceLine: 'Blockchain',
        offer: 'Magic',
        useCases: ['Forecasting', 'Teleportation', 'Teleportation'],
      }),
      vocab,
      60_000,
    );
    expect(out.serviceLine).toBeNull();
    expect(out.offer).toBeNull();
    expect(out.useCases).toEqual(['Forecasting']);
    expect(out.newTermSuggestions).toEqual([
      { kind: 'service_line', name: 'Blockchain' },
      { kind: 'offer', name: 'Magic' },
      { kind: 'use_case', name: 'Teleportation' },
    ]);
  });

  it('maps a case-insensitive match to the canonical vocab value', () => {
    const out = normalizeAnalysis(parse({ serviceLine: ' data & ai ' }), vocab, 60_000);
    expect(out.serviceLine).toBe('Data & AI');
    expect(out.newTermSuggestions).toEqual([]);
  });

  it('clips a proposed term to the length a term can have', () => {
    const name = 'u'.repeat(100);
    const out = normalizeAnalysis(parse({ useCases: [name], serviceLine: null }), vocab, 60_000);
    expect(out.newTermSuggestions).toEqual([{ kind: 'use_case', name: 'u'.repeat(80) }]);
    expect(out.useCases).toEqual([]);
  });

  it('sorts chapters, dedupes by start, and drops those beyond the duration', () => {
    const out = normalizeAnalysis(
      parse({
        chapters: [
          { startMs: 30_000, title: 'Demo' },
          { startMs: 0, title: 'Intro' },
          { startMs: 30_000, title: 'Demo again' },
          { startMs: 90_000, title: 'Past the end' },
        ],
      }),
      vocab,
      60_000,
    );
    expect(out.chapters).toEqual([
      { startMs: 0, title: 'Intro' },
      { startMs: 30_000, title: 'Demo' },
    ]);
  });

  it('keeps the first 60 chapters, which is as many as an edit can save', () => {
    const chapters = Array.from({ length: 80 }, (_, i) => ({
      startMs: i * 1000,
      title: `Part ${i}`,
    }));
    const out = normalizeAnalysis(parse({ chapters }), vocab, 200_000);
    expect(out.chapters).toHaveLength(60);
    expect(out.chapters[0]).toEqual({ startMs: 0, title: 'Part 0' });
    expect(out.chapters[59]).toEqual({ startMs: 59_000, title: 'Part 59' });
  });

  it('merges repeated organisations case-insensitively keeping the earliest mention', () => {
    const out = normalizeAnalysis(
      parse({
        organizations: [
          { name: 'ACME Logistics', source: 'speech', ms: 9000, isLikelyCustomer: true },
          { name: 'acme logistics', source: 'screen', ms: 2000, isLikelyCustomer: true },
          { name: 'Microsoft', source: 'screen', ms: 5000, isLikelyCustomer: false },
        ],
      }),
      vocab,
      60_000,
    );
    expect(out.organizations).toEqual([
      { name: 'acme logistics', source: 'screen', ms: 2000, isLikelyCustomer: true },
      { name: 'Microsoft', source: 'screen', ms: 5000, isLikelyCustomer: false },
    ]);
  });

  it('clips a chapter title to the length an edit can save', () => {
    const out = normalizeAnalysis(
      parse({ chapters: [{ startMs: 0, title: 'x'.repeat(150) }] }),
      vocab,
      60_000,
    );
    expect(out.chapters[0]?.title).toHaveLength(120);
    expect(out.chapters[0]?.title).toBe('x'.repeat(120));
  });

  it('drops bidi marks from a chapter title and the suggested title', () => {
    const out = normalizeAnalysis(
      parse({
        title: 'Invoice\u202e matching',
        chapters: [{ startMs: 0, title: 'Intro\u202e' }],
      }),
      vocab,
      60_000,
    );
    expect(out.title).toBe('Invoice matching');
    expect(out.chapters[0]?.title).toBe('Intro');
  });
});
