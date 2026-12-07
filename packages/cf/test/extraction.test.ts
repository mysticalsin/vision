import { describe, expect, it } from 'vitest';
import { buildOrgExtractionFields } from '@vision/core';
import {
  EXTRACTION_FALLBACK_MODEL,
  EXTRACTION_MODEL,
  FakeExtractionModel,
  WorkersAiExtractionModel,
} from '../src/index.js';
import { MAX_FRAME_BYTES } from '../src/ai/models.js';

describe('WorkersAiExtractionModel', () => {
  it('calls @cf/cloudflare/clairic with data-URL images and parses span-grounded list answers', async () => {
    const calls: { model: string; input: unknown }[] = [];
    const adapter = new WorkersAiExtractionModel({
      async run(model, input) {
        calls.push({ model, input });
        return {
          model: 'clairic-27b',
          answers: {
            mentioned_organizations: {
              type: 'list',
              value: ['Northwind Supply', 'Contoso'],
              spans: [
                [12, 28],
                [33, 40],
              ],
              confidence: 0.99,
            },
          },
          truncated: false,
        };
      },
    });

    const fields = buildOrgExtractionFields();
    const frame = new Uint8Array([0xff, 0xd8, 0xff, 0xd9]).buffer;
    const res = await adapter.extract({
      state: 'Transcript:\nNorthwind Supply and Contoso demo',
      fields,
      images: [frame],
    });

    expect(calls).toHaveLength(1);
    expect(calls[0]!.model).toBe(EXTRACTION_MODEL);
    expect(calls[0]!.input).toEqual({
      model: 'clairic',
      state: 'Transcript:\nNorthwind Supply and Contoso demo',
      fields,
      images: ['data:image/jpeg;base64,/9j/2Q=='],
    });
    expect(res).toEqual({
      model: 'clairic-27b',
      answers: {
        mentioned_organizations: {
          type: 'list',
          value: ['Northwind Supply', 'Contoso'],
          spans: [
            [12, 28],
            [33, 40],
          ],
          confidence: 0.99,
        },
      },
      truncated: false,
    });
  });

  it('strips list instructions and falls back to @cf/cloudflare/clairic-flash when needed', async () => {
    const attempts: { model: string; hasInstructions: boolean; hasImages: boolean }[] = [];
    const adapter = new WorkersAiExtractionModel({
      async run(model, input) {
        const rec = input as Record<string, unknown>;
        const fields = rec['fields'] as Record<string, Record<string, unknown>>;
        const hasInstructions = 'instructions' in (fields['mentioned_organizations'] ?? {});
        const hasImages = Array.isArray(rec['images']);
        attempts.push({ model, hasInstructions, hasImages });
        if (model === EXTRACTION_MODEL) throw new Error('preview schema rejected');
        return {
          model: 'clairic-flash',
          answers: {
            mentioned_organizations: {
              type: 'list',
              value: ['Globex Corp'],
              spans: [[0, 11]],
              confidence: 0.91,
            },
          },
        };
      },
    });

    const res = await adapter.extract({
      state: 'Globex Corp quarterly review',
      fields: buildOrgExtractionFields(),
      images: [new Uint8Array([1, 2, 3]).buffer],
    });

    expect(attempts).toEqual([
      { model: EXTRACTION_MODEL, hasInstructions: true, hasImages: true },
      { model: EXTRACTION_MODEL, hasInstructions: false, hasImages: true },
      { model: EXTRACTION_FALLBACK_MODEL, hasInstructions: true, hasImages: true },
    ]);
    expect(res.model).toBe('clairic-flash');
    expect(res.answers['mentioned_organizations']).toMatchObject({
      type: 'list',
      value: ['Globex Corp'],
    });
  });

  it('parses nested result.answers, drops invalid spans, and clamps confidence', async () => {
    const adapter = new WorkersAiExtractionModel({
      async run() {
        return {
          result: {
            answers: {
              mentioned_organizations: {
                type: 'list',
                value: ['Northwind', 12, 'Contoso'],
                spans: [[0, 9], [9, 3], 'nope'],
                confidence: 1.7,
              },
              founded: { type: 'number', value: Number.NaN, p_null: 0.4, confidence: 0.88 },
              as_of: { type: 'date', value: 2024, confidence: Number.POSITIVE_INFINITY },
              note: { type: 'text', value: 'ok', span: [2, 4], p_null: -1 },
            },
          },
          truncated: true,
        };
      },
    });

    const res = await adapter.extract({
      state: 'Northwind and Contoso',
      fields: buildOrgExtractionFields(),
    });

    expect(res.truncated).toBe(true);
    expect(res.answers['mentioned_organizations']).toEqual({
      type: 'list',
      value: ['Northwind', 12, 'Contoso'],
      spans: [[0, 9], null, null],
      confidence: 1,
    });
    expect(res.answers['founded']).toEqual({
      type: 'number',
      value: null,
      pNull: 0.4,
      confidence: 0.88,
    });
    expect(res.answers['as_of']).toEqual({ type: 'date', value: null });
    expect(res.answers['note']).toEqual({
      type: 'text',
      value: 'ok',
      span: [2, 4],
      pNull: 0,
    });
  });

  it('skips empty answers, empty field sets, and oversized frames without calling later profiles', async () => {
    const calls: { model: string; hasImages: boolean }[] = [];
    const adapter = new WorkersAiExtractionModel({
      async run(model, input) {
        const rec = input as Record<string, unknown>;
        calls.push({ model, hasImages: Array.isArray(rec['images']) });
        if (model === EXTRACTION_MODEL) return { answers: {} };
        return {
          model: 'clairic-flash',
          answers: {
            mentioned_organizations: { type: 'list', value: ['Globex Corp'], confidence: 0.9 },
          },
        };
      },
    });

    const empty = await adapter.extract({ state: 'n/a', fields: {} });
    expect(empty).toEqual({ model: EXTRACTION_MODEL, answers: {} });
    expect(calls).toEqual([]);

    const huge = new ArrayBuffer(MAX_FRAME_BYTES + 1);
    const res = await adapter.extract({
      state: 'Globex Corp quarterly review',
      fields: buildOrgExtractionFields(),
      images: [huge, new ArrayBuffer(0)],
    });
    expect(res.model).toBe('clairic-flash');
    expect(calls.every((call) => call.hasImages === false)).toBe(true);
    expect(calls[0]?.model).toBe(EXTRACTION_MODEL);
    expect(calls.some((call) => call.model === EXTRACTION_FALLBACK_MODEL)).toBe(true);
  });
});

describe('FakeExtractionModel', () => {
  it('deterministically extracts company names with exact character spans', async () => {
    const fake = new FakeExtractionModel();
    const state = 'Transcript:\n[00:05] Demo for ACME Logistics and Northwind Supply.';
    const res = await fake.extract({
      state,
      fields: buildOrgExtractionFields(),
    });

    expect(res.model).toBe('fake-extraction');
    const ans = res.answers['mentioned_organizations'];
    expect(ans?.type).toBe('list');
    if (ans?.type === 'list') {
      expect(ans.value).toEqual(['ACME Logistics', 'Northwind Supply']);
      const firstSpan = ans.spans?.[0];
      expect(firstSpan).toBeDefined();
      expect(state.slice(firstSpan![0], firstSpan![1])).toBe('ACME Logistics');
    }
  });
});
