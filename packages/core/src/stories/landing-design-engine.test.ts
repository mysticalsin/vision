import { describe, expect, it } from 'vitest';
import { LANDING_ARCHETYPES, type SynthesizeLandingInput } from './landing-blueprint.js';
import {
  buildCritiquePrompt,
  buildLandingPrompt,
  critiqueAndPolishLanding,
  designTokensFor,
  mergeModelBlueprint,
  selectArchetype,
  synthesizePersonalizedLanding,
} from './landing-design-engine.js';
import { LANDING_ARTIFACTS, contrastRatio, reviewLandingPack } from './landing-pack.js';
import { landingOfficeDocument, reconLandingDocument } from './landing-share.js';

const FORBIDDEN_PERSONAS = ['Art Director', 'Visual Critic', 'UX Architect', 'Frontend Builder'];
const ULID_VIDEO = '01ARZ3NDEKTSV4RRFFQ69G5FAV';
const ULID_ANON_VIDEO = '01ARZ3NDEKTSV4RRFFQ69G5FAW';

describe('designTokensFor', () => {
  it('preserves exact Mantu and Amaris brand swatches and WCAG >= 4.5 contrast across all archetypes', () => {
    for (const archetype of LANDING_ARCHETYPES) {
      const mantu = designTokensFor('mantu', archetype, false, false);
      expect(mantu.font).toBe('Space Grotesk');
      expect(mantu.background).toBe('#17121A');
      expect(mantu.accent).toBe('#6600AE');
      expect(mantu.highlight).toBe('#F8F060');
      expect(mantu.ink).toBe('#FFFFFF');
      expect(mantu.accentInk).toBe('#F8F060');
      expect(mantu.contrastRatio).toBeGreaterThanOrEqual(4.5);
      expect(contrastRatio(mantu.ink, mantu.background)).toBeGreaterThanOrEqual(4.5);
      expect(contrastRatio(mantu.muted, mantu.background)).toBeGreaterThanOrEqual(4.5);
      expect(contrastRatio(mantu.accentInk, mantu.accent)).toBeGreaterThanOrEqual(4.5);
      expect(contrastRatio(mantu.ink, mantu.surface)).toBeGreaterThanOrEqual(4.5);

      const amaris = designTokensFor('amaris', archetype, false, true);
      expect(amaris.font).toBe('Space Grotesk');
      expect(amaris.background).toBe('#0E0E10');
      expect(amaris.accent).toBe('#1C2567');
      expect(amaris.highlight).toBe('#FFDD77');
      expect(amaris.ink).toBe('#FFFFFF');
      expect(amaris.accentInk).toBe('#FFDD77');
      expect(amaris.motionProfile).toBe('off');
      expect(amaris.contrastRatio).toBeGreaterThanOrEqual(4.5);
      expect(contrastRatio(amaris.ink, amaris.background)).toBeGreaterThanOrEqual(4.5);
      expect(contrastRatio(amaris.accentInk, amaris.accent)).toBeGreaterThanOrEqual(4.5);

      const anon = designTokensFor('mantu', archetype, true, false);
      expect(anon.background).toBe('#F5F2EB');
      expect(anon.accent).not.toBe('#6600AE');
      expect(anon.contrastRatio).toBeGreaterThanOrEqual(4.5);
      expect(contrastRatio(anon.ink, anon.background)).toBeGreaterThanOrEqual(4.5);
      expect(contrastRatio(anon.muted, anon.background)).toBeGreaterThanOrEqual(4.5);
      expect(contrastRatio(anon.accentInk, anon.accent)).toBeGreaterThanOrEqual(4.5);
    }
  });
});

describe('selectArchetype', () => {
  it('selects the strongest archetype automatically and respects explicit overrides', () => {
    expect(
      selectArchetype({
        customer: 'mantu',
        archetype: 'kinetic-showcase',
        anonymized: true,
      }),
    ).toBe('kinetic-showcase');

    expect(
      selectArchetype({
        customer: 'mantu',
        videos: [
          {
            id: ULID_VIDEO,
            kind: 'library',
            title: 'Warehouse Walkthrough',
            src: ULID_VIDEO,
            chapters: [{ title: 'Intro', startMs: 0 }],
            anonymized: false,
          },
          {
            id: ULID_ANON_VIDEO,
            kind: 'library',
            title: 'Telemetry Demo',
            src: ULID_ANON_VIDEO,
            anonymized: true,
          },
        ],
      }),
    ).toBe('cinematic-screening');

    expect(
      selectArchetype({
        customer: 'amaris',
        proposal: {
          id: 'p1',
          title: 'RFP Cloud Data Platform Response',
          sections: [
            { id: 's1', label: 'Architecture', value: 'Lakehouse architecture with full lineage.' },
            { id: 's2', label: 'Governance', value: 'ISO 27001 controls and regional residency.' },
          ],
        },
      }),
    ).toBe('editorial-dossier');

    expect(
      selectArchetype({
        customer: 'mantu',
        meetingNotes: 'Steering committee follow-up on Q4 rollout timeline.',
        meetingQuestions: ['When does phase 2 start?', 'Who owns security sign-off?'],
      }),
    ).toBe('executive-brief');

    expect(
      selectArchetype({
        customer: 'amaris',
        context: 'Interactive AI platform innovation showcase and product demo launch.',
      }),
    ).toBe('kinetic-showcase');

    expect(
      selectArchetype({
        customer: 'mantu',
        context: 'Confidential anonymised capability summary.',
        anonymized: true,
      }),
    ).toBe('minimal-atelier');
  });
});

describe('synthesizePersonalizedLanding', () => {
  const multiSourceInput: SynthesizeLandingInput = {
    customer: 'mantu',
    recipientCompany: 'Nordic Grid Corp',
    recipientName: 'Henrik Lind',
    context:
      'Preparing the Q4 operations modernization briefing for Nordic Grid Corp targeting 38% faster incident triage across 18 countries.',
    documents: [
      {
        id: 'doc-1',
        title: 'Grid Telemetry Architecture Brief',
        kind: 'Technical Brief',
        text: 'Unified ingestion reduces alert fatigue by 42% within 8 weeks.\n- Sub-second event routing across regional substations.\n- Automated root-cause grouping with zero downtime migration.',
      },
    ],
    proposal: {
      id: 'prop-9',
      title: 'Substation Telemetry Modernization Proposal',
      sections: [
        {
          id: 'scope',
          label: 'Delivery Scope',
          value:
            'Rollout across 24 sites under a 99.95% availability commitment and €1.8M phased budget.',
        },
        {
          id: 'governance',
          label: 'Governance & QA',
          value: 'Bi-weekly executive steering reviews with documented runbooks.',
        },
      ],
      pastWork: 'Delivered similar real-time monitoring across 12 European energy utilities.',
    },
    meetingNotes:
      'Henrik Lind: Confirm whether legacy SCADA adapters require custom firmware?\nSarah: Confirmed zero firmware change is needed for tier-1 substations.\nNext step: Share pilot schedule for week 3.',
    meetingQuestions: ['Can telemetry data remain strictly within EU regions?'],
    companyFacts: [
      {
        subject: 'Certified energy engineers',
        value: '450+ specialists',
        source: 'Practice Registry',
      },
      { subject: 'Target SLA', value: '99.95% uptime', source: 'Operations Charter' },
    ],
    news: [
      {
        title: 'European grid operators accelerate real-time telemetry',
        url: 'https://energy.example.com/grid-telemetry-2026',
        published: '2026-10-18',
      },
      {
        title: 'Unsafe non-https link should be excluded',
        url: 'javascript:alert(1)',
        published: '2026-10-19',
      },
    ],
    videos: [
      {
        id: ULID_VIDEO,
        kind: 'library',
        title: 'Real-Time Operations Control Room Demo',
        src: ULID_VIDEO,
        durationMs: 210_000,
        summary: 'Walkthrough of live substation telemetry dashboards and incident workflows.',
        chapters: [
          { title: 'Live Substation Map', startMs: 0 },
          { title: 'Automated Triage', startMs: 75_000 },
          { title: 'Rollout Roadmap', startMs: 150_000 },
        ],
        anonymized: false,
      },
    ],
  };

  it('synthesizes grounded metrics, sections, meeting actions, chaptered videos, ComposedPage, and valid 10-artifact LandingPack', () => {
    const result = synthesizePersonalizedLanding(multiSourceInput);
    const { spec, page, pack, quality } = result;

    expect(spec.version).toBe(1);
    expect(spec.customer).toBe('mantu');
    expect(spec.customerName).toBe('Mantu');
    expect(spec.recipientCompany).toBe('Nordic Grid Corp');
    expect(spec.recipientName).toBe('Henrik Lind');
    expect(spec.archetype).toBe('editorial-dossier');
    expect(quality.passed).toBe(true);
    expect(quality.score).toBe(100);

    // Metrics grounded in inputs
    expect(spec.metrics.length).toBeGreaterThanOrEqual(3);
    expect(spec.metrics.some((m) => m.value.includes('450+') || m.value.includes('99.95%'))).toBe(
      true,
    );

    // Sections include proposal, document, and facts
    expect(spec.sections.some((s) => s.kind === 'proposal')).toBe(true);
    expect(spec.sections.some((s) => s.kind === 'document')).toBe(true);
    expect(spec.sections.some((s) => s.kind === 'fact')).toBe(true);

    // Meeting actions parsed with status & owner
    expect(spec.meetingBrief.length).toBeGreaterThanOrEqual(3);
    expect(spec.meetingBrief.some((item) => item.status === 'open')).toBe(true);
    expect(spec.meetingBrief.some((item) => item.status === 'answered')).toBe(true);
    expect(spec.meetingBrief.some((item) => item.owner === 'Henrik Lind')).toBe(true);

    // News keeps valid HTTPS and drops javascript:
    expect(spec.news).toHaveLength(1);
    expect(spec.news[0]?.url).toBe('https://energy.example.com/grid-telemetry-2026');

    // Video chapters & synthesized chapter caption preserved
    expect(spec.videos).toHaveLength(1);
    expect(spec.videos[0]?.featured).toBe(true);
    expect(spec.videos[0]?.chapters?.length).toBe(3);
    expect(spec.videos[0]?.caption).toContain('3 chapters');

    // Full 10-artifact pack passes baseline reviewLandingPack
    for (const artifact of LANDING_ARTIFACTS) {
      expect(pack.artifacts[artifact]).toBeDefined();
    }
    expect(reviewLandingPack(pack)).toEqual({ passed: true, findings: [] });

    // ComposedPage compatible with office export
    const doc = landingOfficeDocument(page, null);
    expect(reconLandingDocument(page, doc)).toEqual({ passed: true, findings: [] });

    // Zero forbidden persona names & zero Montu across all outputs
    const serialized = JSON.stringify(result);
    for (const persona of FORBIDDEN_PERSONAS) {
      expect(serialized).not.toContain(persona);
    }
    expect(serialized).not.toMatch(/\bMontu\b/i);
  });
});

describe('critiqueAndPolishLanding', () => {
  it('repairs bad contrast, overly long headline with HTML, Montu typo, bad motion, and anonymized leaks', () => {
    const { spec: base } = synthesizePersonalizedLanding({
      customer: 'amaris',
      recipientCompany: 'Acme Bio',
      context: 'Clinical data modernization briefing.',
    });

    const broken = {
      ...base,
      anonymized: true,
      customerName: 'Amaris',
      recipientCompany: 'Acme Bio',
      headline:
        '<b>Montu</b> & Amaris presents an extraordinarily verbose and overly complicated headline for Acme Bio that spans way beyond ninety characters with raw markup',
      ctaLabel: 'Click here',
      tokens: {
        ...base.tokens,
        font: 'Comic Sans MS',
        ink: '#1C2567',
        background: '#0E0E10',
        contrastRatio: 1.4,
      },
      motionSpec: {
        ...base.motionSpec,
        reducedMotion: true,
        profile: 'kinetic' as const,
        titleRuleDurationMs: 900,
        entranceDurationMs: 1200,
        hoverLiftPx: 18,
      },
      videos: [
        {
          id: 'sample:amaris',
          kind: 'sample' as const,
          title: 'Amaris Talk to Data for Acme Bio',
          src: '/landings/amaris.mp4',
          anonymized: false,
        },
        {
          id: ULID_ANON_VIDEO,
          kind: 'library' as const,
          title: 'Clinical Pipeline Walkthrough',
          src: ULID_ANON_VIDEO,
          section: 'anonymised',
          chapters: [
            { title: 'Late Chapter', startMs: 60_000 },
            { title: 'Opening Chapter', startMs: 0 },
          ],
          anonymized: true,
        },
      ],
    };

    const { spec: polished, quality } = critiqueAndPolishLanding(broken, {
      recipientCompany: 'Acme Bio',
    });

    expect(quality.passed).toBe(true);
    expect(quality.score).toBe(100);
    expect(quality.passes).toBeGreaterThanOrEqual(2);
    expect(quality.repairsApplied.length).toBeGreaterThanOrEqual(3);

    // Contrast & font repaired
    expect(polished.tokens.font).toBe('Space Grotesk');
    expect(polished.tokens.contrastRatio).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio(polished.tokens.ink, polished.tokens.background)).toBeGreaterThanOrEqual(
      4.5,
    );

    // Headline distilled & sanitized
    expect(polished.headline.length).toBeLessThanOrEqual(90);
    expect(polished.headline).not.toContain('<b>');
    expect(polished.headline).not.toMatch(/\bMontu\b/i);

    // Accessible CTA repaired
    expect(polished.ctaLabel).not.toBe('Click here');

    // Reduced motion enforced
    expect(polished.tokens.motionProfile).toBe('off');
    expect(polished.motionSpec.titleRuleDurationMs).toBe(0);
    expect(polished.motionSpec.entranceDurationMs).toBe(0);
    expect(polished.motionSpec.hoverLiftPx).toBe(0);

    // Anonymization enforced & chapters sorted
    expect(polished.customerName).toBe('');
    expect(polished.recipientCompany).toBe('');
    expect(polished.videos.map((v) => v.id)).toEqual([ULID_ANON_VIDEO]);
    expect(polished.videos[0]?.chapters?.map((c) => c.startMs)).toEqual([0, 60_000]);
    expect(polished.headline.toLowerCase()).not.toContain('amaris');
    expect(polished.headline.toLowerCase()).not.toContain('acme');
  });
});

describe('buildLandingPrompt, buildCritiquePrompt & mergeModelBlueprint', () => {
  const input: SynthesizeLandingInput = {
    customer: 'mantu',
    recipientCompany: 'Vanguard Rail',
    context: 'Predictive maintenance briefing reducing downtime by 28%.',
    news: [
      {
        title: 'Rail telemetry reduces unplanned stops',
        url: 'https://rail.example.com/telemetry-report',
        published: '2026-10-05',
      },
    ],
    videos: [
      {
        id: ULID_VIDEO,
        kind: 'library',
        title: 'Predictive Maintenance Walkthrough',
        src: ULID_VIDEO,
        anonymized: false,
      },
    ],
  };

  it('builds grounded JSON-only prompts with zero internal persona names', () => {
    const { spec, quality } = synthesizePersonalizedLanding(input);
    const prompt = buildLandingPrompt(input);
    const critique = buildCritiquePrompt(spec, quality);

    expect(prompt.system).toContain('JSON');
    expect(prompt.user).toContain('<briefing_data>');
    expect(prompt.user).toContain('Vanguard Rail');
    expect(critique.system).toContain('JSON');
    expect(critique.user).toContain('<current_blueprint>');

    const combined = `${prompt.system}\n${prompt.user}\n${critique.system}\n${critique.user}`;
    for (const persona of FORBIDDEN_PERSONAS) {
      expect(combined).not.toContain(persona);
    }
  });

  it('merges valid raw & fenced JSON, strips HTML/XSS, preserves grounded videos/URLs, and rejects malformed or secret-leaking output', () => {
    const { spec: base } = synthesizePersonalizedLanding(input);

    // 1. Valid fenced JSON with XSS attempt, Montu typo, fabricated URL, and safe videoCaption
    const fencedReply = [
      'Here is your refined blueprint:',
      '```json',
      JSON.stringify({
        archetype: 'kinetic-showcase',
        headline: '<script>alert(1)</script><b>Montu</b> cuts rail downtime by 28%',
        lede: 'Predictive telemetry built for Vanguard Rail.<img src=x onerror=alert(1)>',
        ctaLabel: 'Schedule the telemetry review',
        sections: [
          {
            id: 'rail-scope',
            kind: 'executive',
            heading: 'Fleet diagnostics',
            body: 'Continuous sensor analytics across 120 locomotives.',
            url: 'https://evil.example.com/phish',
          },
          {
            id: 'verified-link',
            kind: 'news',
            heading: 'Industry context',
            body: 'Confirmed rail benchmark.',
            url: 'https://rail.example.com/telemetry-report',
          },
        ],
        videoCaptions: {
          [ULID_VIDEO]: 'Live control-room demo <em>with telemetry chapters</em>',
          'fabricated-id': 'Should be ignored',
        },
        videos: [
          {
            id: 'evil',
            kind: 'url',
            title: 'Injected',
            src: 'https://evil.example.com/video.mp4',
            anonymized: false,
          },
        ],
      }),
      '```',
    ].join('\n');

    const merged = mergeModelBlueprint(base, fencedReply, input);
    expect(merged).not.toBeNull();
    expect(merged?.quality.passed).toBe(true);
    expect(merged?.spec.archetype).toBe('kinetic-showcase');
    expect(merged?.spec.headline).toBe('Mantu cuts rail downtime by 28%');
    expect(merged?.spec.headline).not.toContain('script');
    expect(merged?.spec.headline).not.toContain('alert');
    expect(merged?.spec.lede).not.toContain('<img');
    expect(merged?.spec.lede).toContain('Vanguard Rail');

    // Grounded video preserved, fabricated video rejected, caption sanitized
    expect(merged?.spec.videos).toHaveLength(1);
    expect(merged?.spec.videos[0]?.id).toBe(ULID_VIDEO);
    expect(merged?.spec.videos[0]?.src).toBe(ULID_VIDEO);
    expect(merged?.spec.videos[0]?.caption).toBe('Live control-room demo with telemetry chapters');

    // Ungrounded URL stripped; grounded URL kept
    expect(merged?.spec.sections.find((s) => s.id === 'rail-scope')?.url).toBeUndefined();
    expect(merged?.spec.sections.find((s) => s.id === 'verified-link')?.url).toBe(
      'https://rail.example.com/telemetry-report',
    );

    // 2. Rejects malformed, empty, or unrelated JSON
    expect(mergeModelBlueprint(base, 'not json at all', input)).toBeNull();
    expect(mergeModelBlueprint(base, '{}', input)).toBeNull();
    expect(mergeModelBlueprint(base, '{"unrelated": true}', input)).toBeNull();
    expect(mergeModelBlueprint(base, '["array"]', input)).toBeNull();

    // 3. Rejects secret leaks (both explicit and pattern-based)
    expect(
      mergeModelBlueprint(
        base,
        JSON.stringify({ headline: 'Leak sk-ant-api03-secretvalue123456' }),
        input,
      ),
    ).toBeNull();
    expect(
      mergeModelBlueprint(
        base,
        JSON.stringify({ headline: 'Contains custom-secret-key-999' }),
        input,
        { forbiddenSecrets: ['custom-secret-key-999'] },
      ),
    ).toBeNull();
  });
});
