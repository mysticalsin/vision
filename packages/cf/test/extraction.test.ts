import { describe, expect, it } from 'vitest';
import { buildOrgExtractionFields } from '@vision/core';
import {
  EXTRACTION_FALLBACK_MODEL,
  EXTRACTION_MODEL,
  FakeExtractionModel,
  WorkersAiExtractionModel,
} from '../src/index.js';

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
