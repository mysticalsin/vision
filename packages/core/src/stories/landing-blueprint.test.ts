import { describe, expect, it } from 'vitest';
import {
  ARCHETYPE_CATALOG,
  LANDING_ARCHETYPES,
  makeLandingSlug,
  rankVisionVideosForContext,
  scrubAnonymizedSpec,
  specToComposedPage,
  type PersonalizedLandingSpec,
  type VisionVideoCandidate,
} from './landing-blueprint.js';
import { synthesizePersonalizedLanding } from './landing-design-engine.js';
import { LANDING_MARK, landingOfficeDocument, reconLandingDocument } from './landing-share.js';

const FORBIDDEN_PERSONAS = ['Art Director', 'Visual Critic', 'UX Architect', 'Frontend Builder'];

const ULID_A = '01ARZ3NDEKTSV4RRFFQ69G5FAV';
const ULID_B = '01ARZ3NDEKTSV4RRFFQ69G5FAW';
const ULID_C = '01ARZ3NDEKTSV4RRFFQ69G5FAX';
const ULID_D = '01ARZ3NDEKTSV4RRFFQ69G5FAY';

describe('landing-blueprint catalog & slug generation', () => {
  it('defines all five archetypes with complete metadata and zero internal persona labels', () => {
    expect(LANDING_ARCHETYPES).toEqual([
      'cinematic-screening',
      'editorial-dossier',
      'executive-brief',
      'kinetic-showcase',
      'minimal-atelier',
    ]);
    for (const id of LANDING_ARCHETYPES) {
      const meta = ARCHETYPE_CATALOG[id];
      expect(meta.id).toBe(id);
      expect(meta.label.length).toBeGreaterThan(3);
      expect(meta.tagline.length).toBeGreaterThan(10);
      expect(meta.description.length).toBeGreaterThan(20);
      expect(meta.bestFor.length).toBeGreaterThan(10);
      expect(meta.heroLayout).toBeTruthy();
      expect(meta.motionProfile).toBeTruthy();
      expect(meta.ambientMode).toBeTruthy();
    }
    const serialized = JSON.stringify(ARCHETYPE_CATALOG);
    for (const persona of FORBIDDEN_PERSONAS) {
      expect(serialized).not.toContain(persona);
    }
  });

  it('builds lowercase URL-safe slugs capped at 64 chars and never emits montu', () => {
    const slug = makeLandingSlug('mantu', 'Helios Logistics — Q4 Warehouse Review!', '01J9XYZ');
    expect(slug).toMatch(/^[a-z0-9-]+$/);
    expect(slug.length).toBeLessThanOrEqual(64);
    expect(slug).toBe('mantu-helios-logistics-q4-warehouse-review-01j9xyz');

    const longSlug = makeLandingSlug(
      'amaris',
      'Comprehensive Multi-Region Supply Chain Modernisation & Telemetry Transformation Dossier',
      '01j9abc12',
    );
    expect(longSlug.length).toBeLessThanOrEqual(64);
    expect(longSlug.endsWith('-01j9abc12')).toBe(true);
    expect(longSlug).toMatch(/^[a-z0-9-]+$/);

    const noMontu = makeLandingSlug('Montu', 'Montu Global Operations', 'montu99');
    expect(noMontu.toLowerCase()).not.toContain('montu');
    expect(noMontu).toContain('mantu');
  });
});

describe('rankVisionVideosForContext', () => {
  const candidates: readonly VisionVideoCandidate[] = [
    {
      id: ULID_A,
      title: 'Warehouse Telemetry & Operations Automation',
      summary: 'End-to-end fulfillment visibility across European distribution hubs.',
      section: 'external',
      serviceLine: 'Operations & Supply Chain',
      offer: 'Smart Logistics',
      useCases: ['Warehouse Automation', 'Real-time Telemetry'],
      customers: ['Helios Logistics'],
      durationMs: 185_000,
      chapters: [
        { title: 'Warehouse Intake', startMs: 0 },
        { title: 'Live Telemetry Rollout', startMs: 65_000 },
      ],
      published: true,
    },
    {
      id: ULID_B,
      title: 'Distribution Hub Automation Walkthrough',
      summary: 'Anonymised walkthrough of automated warehouse scanning and dispatch.',
      section: 'anonymised',
      serviceLine: 'Operations',
      offer: 'Supply Chain',
      useCases: ['Warehouse Automation'],
      durationMs: 142_000,
      chapters: [{ title: 'Automated Scanning', startMs: 0 }],
      published: true,
    },
    {
      id: ULID_C,
      title: 'Mantu Helios Logistics Case Film',
      summary: 'Named film misfiled under anonymised section.',
      section: 'anonymised',
      serviceLine: 'Operations',
      customers: ['Helios Logistics'],
      published: true,
    },
    {
      id: ULID_D,
      title: 'Draft Unpublished Warehouse Clip',
      summary: 'Still in editing.',
      section: 'anonymised',
      published: false,
    },
  ];

  it('ranks published Vision videos by multi-source relevance with human-readable reasons', () => {
    const ranked = rankVisionVideosForContext({
      candidates,
      customer: 'mantu',
      recipientCompany: 'Helios Logistics',
      context: 'Warehouse telemetry rollout and automation across distribution hubs.',
      proposal: {
        id: 'prop-1',
        title: 'Smart Logistics Transformation',
        sections: [
          {
            id: 'scope',
            label: 'Scope',
            value: 'Deploy automated scanning and real-time telemetry across 14 warehouses.',
          },
        ],
      },
      anonymized: false,
    });

    // Unpublished candidate is excluded
    expect(ranked.map((r) => r.candidate.id)).not.toContain(ULID_D);
    expect(ranked[0]?.candidate.id).toBe(ULID_A);
    expect(ranked[0]?.score).toBeGreaterThan(ranked[1]?.score ?? 0);
    expect(ranked[0]?.reasons.length).toBeGreaterThan(0);
    expect(ranked[0]?.reasons.some((reason) => reason.includes('Helios Logistics'))).toBe(true);
    expect(ranked[0]?.attachment.chapters?.length).toBe(2);
  });

  it('strictly filters to section === anonymised and drops customer-named titles when anonymized', () => {
    const ranked = rankVisionVideosForContext({
      candidates,
      customer: 'mantu',
      recipientCompany: 'Helios Logistics',
      context: 'Warehouse automation and automated scanning walkthrough.',
      anonymized: true,
    });

    expect(ranked.map((r) => r.candidate.id)).toEqual([ULID_B]);
    expect(ranked[0]?.attachment.anonymized).toBe(true);
    expect(ranked[0]?.attachment.customers).toBeUndefined();
    expect(ranked[0]?.reasons.some((reason) => /anonymised/i.test(reason))).toBe(true);
  });
});

describe('scrubAnonymizedSpec & specToComposedPage', () => {
  it('strictly strips customer name, slug, montu, recipientCompany, non-anonymised videos, and customer URLs', () => {
    const { spec } = synthesizePersonalizedLanding({
      customer: 'mantu',
      recipientCompany: 'Helios Logistics',
      recipientName: 'Claire Moreau',
      context:
        'Mantu and Montu teams prepared a warehouse telemetry proposal for Helios Logistics led by Claire Moreau.',
      news: [
        {
          title: 'Helios Logistics expands European hubs',
          url: 'https://news.example.com/helios-logistics-hubs',
          published: '2026-10-01',
        },
        {
          title: 'European freight automation benchmark 2026',
          url: 'https://news.example.com/freight-benchmark-2026',
          published: '2026-10-12',
        },
      ],
      videos: [
        {
          id: ULID_A,
          kind: 'library',
          title: 'Mantu Warehouse Film for Helios Logistics',
          src: ULID_A,
          anonymized: false,
          customers: ['Helios Logistics'],
        },
        {
          id: ULID_B,
          kind: 'library',
          title: 'Automated Hub Dispatch Walkthrough',
          src: ULID_B,
          section: 'anonymised',
          anonymized: true,
        },
      ],
      anonymized: false,
    });

    const forcedAnon: PersonalizedLandingSpec = { ...spec, anonymized: true };
    const scrubbed = scrubAnonymizedSpec(forcedAnon);

    expect(scrubbed.customerName).toBe('');
    expect(scrubbed.recipientCompany).toBe('');
    expect(scrubbed.recipientName).toBeUndefined();
    expect(scrubbed.videos.map((v) => v.id)).toEqual([ULID_B]);
    expect(scrubbed.news.map((n) => n.url)).toEqual([
      'https://news.example.com/freight-benchmark-2026',
    ]);

    const visibleText = JSON.stringify({
      customerName: scrubbed.customerName,
      recipientCompany: scrubbed.recipientCompany,
      eyebrow: scrubbed.eyebrow,
      headline: scrubbed.headline,
      lede: scrubbed.lede,
      executiveSummary: scrubbed.executiveSummary,
      ctaLabel: scrubbed.ctaLabel,
      ctaNote: scrubbed.ctaNote,
      workHighlights: scrubbed.workHighlights,
      story: scrubbed.story,
      sections: scrubbed.sections,
      metrics: scrubbed.metrics,
      meetingBrief: scrubbed.meetingBrief,
      news: scrubbed.news,
      videos: scrubbed.videos,
      sources: scrubbed.sources,
    }).toLowerCase();

    expect(visibleText).not.toContain('mantu');
    expect(visibleText).not.toContain('montu');
    expect(visibleText).not.toContain('amaris');
    expect(visibleText).not.toContain('helios');
    expect(visibleText).not.toContain('claire');
    expect(visibleText).not.toContain('moreau');
  });

  it('converts spec to ComposedPage compatible with landingOfficeDocument and reconLandingDocument', () => {
    const mantuResult = synthesizePersonalizedLanding({
      customer: 'mantu',
      recipientCompany: 'Helios Logistics',
      context: 'Cut dock turnaround by 34% across 14 European hubs within 12 weeks.',
      proposal: {
        id: 'prop-42',
        title: 'European Warehouse Telemetry Rollout',
        sections: [
          {
            id: 'delivery',
            label: 'Delivery Plan',
            value: 'Phase 1 covers 6 priority warehouses with 99.9% uptime SLA.',
          },
        ],
      },
      meetingQuestions: ['Will legacy ERP connectors support hourly sync?'],
      news: [
        {
          title: 'Supply chain telemetry adoption rises',
          url: 'https://industry.example.com/telemetry-2026',
          published: '2026-11-01',
        },
      ],
    });

    const page = specToComposedPage(mantuResult.spec);
    const officeDoc = landingOfficeDocument(page, 'Confidential — Helios');
    expect(reconLandingDocument(page, officeDoc)).toEqual({ passed: true, findings: [] });
    expect(officeDoc.companyLabel).toBe('Mantu');
    expect(officeDoc.images).toEqual([LANDING_MARK]);
    expect(officeDoc.theme).toEqual({
      background: '#17121A',
      highlight: '#F8F060',
      ink: '#FFFFFF',
    });

    const anonResult = synthesizePersonalizedLanding({
      customer: 'mantu',
      recipientCompany: 'Helios Logistics',
      context: 'Cut dock turnaround by 34% across 14 European hubs.',
      anonymized: true,
    });
    const anonPage = specToComposedPage(anonResult.spec);
    const anonOfficeDoc = landingOfficeDocument(anonPage, null);
    expect(reconLandingDocument(anonPage, anonOfficeDoc)).toEqual({ passed: true, findings: [] });
    expect(anonOfficeDoc.companyLabel).toBe('Vision');
    expect(anonOfficeDoc.images).toEqual([]);
    expect(anonOfficeDoc.theme).toBeUndefined();
    expect(JSON.stringify(anonPage).toLowerCase()).not.toContain('mantu');
    expect(JSON.stringify(anonPage).toLowerCase()).not.toContain('helios');
  });
});
