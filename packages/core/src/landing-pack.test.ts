import { describe, expect, it } from 'vitest';
import {
  ANONYMIZE_PIPELINE_STATE,
  anonymizeReport,
  mayRecordLandingView,
  runAnonymizePipeline,
} from './landing-pack.js';
import {
  CreateLandingPackBody,
  LandingPackDocument,
  LandingViewEventBody,
  LandingViewEventRecord,
} from './schemas/landing.js';

const VIDEO = '01ARZ3NDEKTSV4RRFFQ69G5FAV';
const OTHER = '01ARZ3NDEKTSV4RRFFQ69G5FAW';
const PACK = '01ARZ3NDEKTSV4RRFFQ69G5FAX';
const VISITOR = '01ARZ3NDEKTSV4RRFFQ69G5FAY';

const document = {
  version: 1 as const,
  blocks: [
    { type: 'hero' as const, headline: 'Northwind intro', subhead: 'A short film' },
    { type: 'video' as const, videoId: VIDEO },
    { type: 'cta' as const, label: 'Talk to us', href: 'https://example.com/northwind' },
  ],
};

describe('LandingPack document', () => {
  it('accepts a hero, one video block and a CTA', () => {
    expect(LandingPackDocument.parse(document)).toEqual(document);
  });

  it('rejects an HTML block, extra blocks, a different order and markup', () => {
    const cases = [
      {
        version: 1,
        blocks: [{ type: 'html', html: '<script>alert(1)</script>' }],
      },
      {
        version: 1,
        blocks: [...document.blocks, { type: 'hero', headline: 'Again' }],
      },
      {
        version: 1,
        blocks: [document.blocks[2], document.blocks[0], document.blocks[1]],
      },
      {
        version: 1,
        html: '<h1>Freeform</h1>',
        blocks: document.blocks,
      },
      {
        version: 1,
        blocks: [{ type: 'hero', headline: '<b>Hi</b>' }, document.blocks[1], document.blocks[2]],
      },
      {
        version: 1,
        blocks: [
          document.blocks[0],
          document.blocks[1],
          { type: 'cta', label: 'Go', href: 'javascript:alert(1)' },
        ],
      },
      {
        version: 1,
        blocks: [
          document.blocks[0],
          document.blocks[1],
          { type: 'cta', label: 'Go', href: 'http://example.com/plain' },
        ],
      },
    ];
    for (const candidate of cases) {
      expect(LandingPackDocument.safeParse(candidate).success, JSON.stringify(candidate)).toBe(
        false,
      );
    }
  });

  it('requires the video block to be the bound video', () => {
    const parsed = CreateLandingPackBody.safeParse({
      videoId: VIDEO,
      slug: 'northwind-intro',
      anonymize: false,
      document: {
        ...document,
        blocks: [document.blocks[0], { type: 'video', videoId: OTHER }, document.blocks[2]],
      },
    });
    expect(parsed.success).toBe(false);
  });
});

describe('landing view event', () => {
  it('records who, when and which pack, and nothing else', () => {
    const event = {
      id: '01ARZ3NDEKTSV4RRFFQ69G5FAZ',
      packId: PACK,
      visitorId: VISITOR,
      occurredAt: 1_700_000_000_000,
    };
    expect(LandingViewEventRecord.parse(event)).toEqual(event);
    expect(LandingViewEventRecord.safeParse({ ...event, watchedMs: 10, score: 1 }).success).toBe(
      false,
    );
  });

  it('accepts only a view, not a play or a progress report', () => {
    expect(LandingViewEventBody.parse({ type: 'view' })).toEqual({ type: 'view' });
    for (const type of ['play', 'progress', 'complete', 'open']) {
      expect(LandingViewEventBody.safeParse({ type }).success).toBe(false);
    }
    expect(LandingViewEventBody.safeParse({ type: 'view', watchedMs: 1 }).success).toBe(false);
  });

  it('does not record without an explicit allow', () => {
    expect(mayRecordLandingView(null)).toBe(false);
    expect(mayRecordLandingView(false)).toBe(false);
    expect(mayRecordLandingView(true)).toBe(true);
  });
});

describe('anonymise pipeline', () => {
  it('is not run: the report says so, and calling the pipeline throws', () => {
    expect(anonymizeReport(true)).toEqual({ requested: true, pipeline: ANONYMIZE_PIPELINE_STATE });
    expect(anonymizeReport(false).pipeline).toBe('not_run');
    expect(() => runAnonymizePipeline()).toThrow(/not run/);
  });
});
