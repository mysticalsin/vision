import { describe, expect, it } from 'vitest';
import { buildDecisionState } from './decision.js';
import {
  buildOrgExtractionFields,
  locateSpanInDecisionState,
  mergeExtractedOrganizations,
  type ExtractionResponse,
} from './extraction.js';
import type { Analysis } from './types.js';

const STATE = buildDecisionState(
  '[00:05] Welcome to our cloud architecture walkthrough for Northwind Supply.\n[00:42] Later we integrated Contoso Analytics.',
  [
    { ms: 12_000, text: 'Slide 1: Overview' },
    { ms: 95_000, text: 'Initech Banking Portal' },
  ],
);

describe('locateSpanInDecisionState', () => {
  it('resolves transcript spans to speech and exact [mm:ss] offset', () => {
    const start = STATE.indexOf('Contoso Analytics');
    const loc = locateSpanInDecisionState(STATE, [start, start + 'Contoso Analytics'.length]);
    expect(loc).toEqual({ source: 'speech', ms: 42_000 });
  });

  it('resolves on-screen text spans to screen and exact [mm:ss] offset', () => {
    const start = STATE.indexOf('Initech Banking');
    const loc = locateSpanInDecisionState(STATE, [start, start + 'Initech Banking'.length]);
    expect(loc).toEqual({ source: 'screen', ms: 95_000 });
  });

  it('falls back to case-insensitive text search when span is omitted', () => {
    const loc = locateSpanInDecisionState(STATE, null, 'northwind supply');
    expect(loc).toEqual({ source: 'speech', ms: 5_000 });
  });
});

describe('mergeExtractedOrganizations', () => {
  const existing: Analysis['organizations'] = [
    { name: 'Northwind Supply Inc.', source: 'speech', ms: 5_000, isLikelyCustomer: true },
  ];

  it('adds missed span-grounded organisations and dedupes existing ones by normalized name', () => {
    const fields = buildOrgExtractionFields();
    expect(fields['mentioned_organizations']?.type).toBe('list');

    const extraction: ExtractionResponse = {
      model: 'clairic-27b',
      answers: {
        mentioned_organizations: {
          type: 'list',
          value: ['Northwind Supply', 'Contoso Analytics', 'Initech Banking'],
          spans: [
            [STATE.indexOf('Northwind Supply'), STATE.indexOf('Northwind Supply') + 16],
            [STATE.indexOf('Contoso Analytics'), STATE.indexOf('Contoso Analytics') + 17],
            [STATE.indexOf('Initech Banking'), STATE.indexOf('Initech Banking') + 15],
          ],
          confidence: 0.98,
        },
      },
    };

    const merged = mergeExtractedOrganizations(existing, STATE, extraction);
    expect(merged).toEqual([
      existing[0],
      { name: 'Contoso Analytics', source: 'speech', ms: 42_000, isLikelyCustomer: true },
      { name: 'Initech Banking', source: 'screen', ms: 95_000, isLikelyCustomer: true },
    ]);
  });

  it('ignores low-confidence or null extraction responses', () => {
    expect(mergeExtractedOrganizations(existing, STATE, null)).toEqual(existing);
    expect(
      mergeExtractedOrganizations(existing, STATE, {
        model: 'clairic-27b',
        answers: {
          mentioned_organizations: {
            type: 'list',
            value: ['Hallucinated Org'],
            confidence: 0.2,
          },
        },
      }),
    ).toEqual(existing);
  });
});
