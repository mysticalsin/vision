import { describe, expect, it } from 'vitest';
import {
  applyVideoDecisions,
  buildDecisionState,
  buildKevTrainingRecord,
  buildOrgCustomerQuestions,
  buildVideoTriageQuestions,
  DECISION_CUSTOMER_THRESHOLD,
  DECISION_MAX_QUESTIONS,
  DECISION_NONE_OPTION,
  formatKevJsonl,
  KEV_TRAIN_STATE_MAX_CHARS,
  type DecisionResponse,
} from './decision.js';
import type { Analysis, AnalysisVocab } from './types.js';

const VOCAB: AnalysisVocab = {
  serviceLines: ['Data', 'Cloud', 'Engineering'],
  offers: ['Audit', 'Migration'],
  useCases: ['Invoice Automation', 'Demand Forecasting'],
};

const BASE_ANALYSIS: Analysis = {
  title: 'ACME Cloud Walkthrough',
  summary: 'Walkthrough of cloud migration for ACME Logistics.',
  chapters: [{ startMs: 0, title: 'Intro' }],
  language: 'en',
  serviceLine: 'Data',
  offer: null,
  useCases: ['Invoice Automation'],
  newTermSuggestions: [],
  organizations: [
    { name: 'ACME Logistics', source: 'speech', ms: 1000, isLikelyCustomer: true },
    { name: 'Snowflake', source: 'screen', ms: 2000, isLikelyCustomer: true },
  ],
};

describe('buildDecisionState', () => {
  it('formats transcript and screen text deterministically and enforces maxChars', () => {
    const state = buildDecisionState(
      'Welcome to the demo',
      [{ ms: 12_000, text: 'ACME Dashboard' }],
      1000,
    );
    expect(state).toBe(
      'Transcript:\nWelcome to the demo\n\nOn-screen text:\n[00:12] ACME Dashboard',
    );

    const longState = buildDecisionState(
      'a'.repeat(5000),
      Array.from({ length: 100 }, (_, i) => ({ ms: i * 1000, text: 'b'.repeat(50) })),
      KEV_TRAIN_STATE_MAX_CHARS,
    );
    expect(longState.length).toBeLessThanOrEqual(KEV_TRAIN_STATE_MAX_CHARS);
  });

  it('uses (none) placeholders for empty transcript or screen text', () => {
    expect(buildDecisionState('', [])).toBe('Transcript:\n(none)\n\nOn-screen text:\n(none)');
  });
});

describe('buildVideoTriageQuestions', () => {
  it('builds typed questions with mandatory instructions and explicit abstention option', () => {
    const plan = buildVideoTriageQuestions(VOCAB);
    expect(Object.keys(plan.questions)).toEqual([
      'contains_customer_identity',
      'review_risk',
      'service_line',
      'offer',
      'use_case_0',
      'use_case_1',
    ]);
    for (const q of Object.values(plan.questions)) {
      expect(q.instructions.trim().length).toBeGreaterThan(0);
    }
    const sl = plan.questions['service_line'];
    expect(sl?.type).toBe('choice');
    if (sl?.type === 'choice') {
      expect(Object.keys(sl.criteria)).toEqual([
        'Data',
        'Cloud',
        'Engineering',
        DECISION_NONE_OPTION,
      ]);
    }
  });

  it('caps total questions at Clef maximum (64) even with large taxonomies', () => {
    const hugeVocab: AnalysisVocab = {
      serviceLines: ['Data'],
      offers: ['Audit'],
      useCases: Array.from({ length: 120 }, (_, i) => `Use Case ${i}`),
    };
    const plan = buildVideoTriageQuestions(hugeVocab);
    expect(Object.keys(plan.questions).length).toBe(DECISION_MAX_QUESTIONS);
    expect(plan.useCaseByQuestionId.size).toBe(DECISION_MAX_QUESTIONS - 4);
  });
});

describe('applyVideoDecisions', () => {
  it('calibrates taxonomy picks, merges use cases, records triage, and scores organizations', () => {
    const triagePlan = buildVideoTriageQuestions(VOCAB);
    const orgPlan = buildOrgCustomerQuestions(BASE_ANALYSIS.organizations);

    const triageResponse: DecisionResponse = {
      model: '@cf/cloudflare/clef-flash',
      answers: {
        contains_customer_identity: { type: 'noul', noul: 0.9124 },
        review_risk: {
          type: 'score',
          score: 1.78,
          confidence: 0.84,
          legend: { '0': 'clean', '1': 'check', '2': 'sensitive' },
          probabilities: { '0': 0.05, '1': 0.12, '2': 0.83 },
        },
        service_line: {
          type: 'choice',
          choice: 'Cloud',
          confidence: 0.72,
          probabilities: { Data: 0.1, Cloud: 0.8, Engineering: 0.05, [DECISION_NONE_OPTION]: 0.05 },
        },
        offer: {
          type: 'choice',
          choice: 'Migration',
          confidence: 0.3, // below threshold: should NOT override base null
          probabilities: { Audit: 0.2, Migration: 0.45, [DECISION_NONE_OPTION]: 0.35 },
        },
        use_case_0: { type: 'noul', noul: 0.8 },
        use_case_1: { type: 'noul', noul: 0.75 },
      },
    };

    const orgResponse: DecisionResponse = {
      model: '@cf/cloudflare/clef-flash',
      answers: {
        org_0: { type: 'noul', noul: 0.934 },
        org_1: { type: 'noul', noul: 0.091 },
      },
    };

    const merged = applyVideoDecisions(
      BASE_ANALYSIS,
      VOCAB,
      triagePlan,
      triageResponse,
      orgPlan,
      orgResponse,
    );

    expect(merged.serviceLine).toBe('Cloud');
    expect(merged.offer).toBeNull();
    expect(merged.useCases).toEqual(['Invoice Automation', 'Demand Forecasting']);
    expect(merged.triage).toEqual({
      model: '@cf/cloudflare/clef-flash',
      containsCustomerProbability: 0.912,
      reviewRisk: 1.78,
      reviewRiskLabel: 'sensitive',
      serviceLineConfidence: 0.72,
      offerConfidence: 0.3,
    });
    expect(merged.organizations).toEqual([
      {
        name: 'ACME Logistics',
        source: 'speech',
        ms: 1000,
        isLikelyCustomer: true,
        customerConfidence: 0.934,
      },
      {
        name: 'Snowflake',
        source: 'screen',
        ms: 2000,
        isLikelyCustomer: false,
        customerConfidence: 0.091,
      },
    ]);
    expect(merged.organizations[1]!.customerConfidence).toBeLessThan(DECISION_CUSTOMER_THRESHOLD);
  });

  it('returns base analysis unchanged when decision responses are null', () => {
    const plan = buildVideoTriageQuestions(VOCAB);
    const merged = applyVideoDecisions(BASE_ANALYSIS, VOCAB, plan, null, null, null);
    expect(merged).toEqual(BASE_ANALYSIS);
  });
});

describe('buildKevTrainingRecord & formatKevJsonl', () => {
  it('produces Kev JSONL records with exact train/serve question parity', () => {
    const prodTriage = buildVideoTriageQuestions(VOCAB);
    const prodOrgs = buildOrgCustomerQuestions([
      { name: 'ACME Logistics', source: 'speech' },
      { name: 'Snowflake', source: 'screen' },
    ]);

    const record = buildKevTrainingRecord({
      transcript: '[00:01] We migrated ACME Logistics onto Snowflake.',
      screenText: [{ ms: 2000, text: 'ACME Logistics Cloud Migration' }],
      vocab: VOCAB,
      section: 'customers',
      serviceLine: 'Cloud',
      offer: 'Migration',
      useCases: ['Demand Forecasting'],
      resolvedDetections: [
        { text: 'ACME Logistics', source: 'speech', status: 'confirmed' },
        { text: 'Snowflake', source: 'screen', status: 'dismissed' },
      ],
    });

    expect(record).not.toBeNull();
    expect(record!.state.length).toBeLessThanOrEqual(KEV_TRAIN_STATE_MAX_CHARS);

    // Every exported question must preserve exact production instructions and criteria.
    expect(record!.questions['contains_customer_identity']).toEqual({
      ...prodTriage.questions['contains_customer_identity'],
      label: true,
    });
    expect(record!.questions['review_risk']).toEqual({
      ...prodTriage.questions['review_risk'],
      label: 2,
    });
    expect(record!.questions['service_line']).toEqual({
      ...prodTriage.questions['service_line'],
      label: 'Cloud',
    });
    expect(record!.questions['offer']).toEqual({
      ...prodTriage.questions['offer'],
      label: 'Migration',
    });
    expect(record!.questions['use_case_0']).toEqual({
      ...prodTriage.questions['use_case_0'],
      label: false,
    });
    expect(record!.questions['use_case_1']).toEqual({
      ...prodTriage.questions['use_case_1'],
      label: true,
    });
    expect(record!.questions['org_0']).toEqual({
      ...prodOrgs.questions['org_0'],
      label: true,
    });
    expect(record!.questions['org_1']).toEqual({
      ...prodOrgs.questions['org_1'],
      label: false,
    });

    const jsonl = formatKevJsonl([record!]);
    expect(jsonl.endsWith('\n')).toBe(true);
    expect(JSON.parse(jsonl.trim())).toEqual(record);

    const checkedAnonymised = buildKevTrainingRecord({
      transcript: '[00:01] Demo built on Snowflake with anonymised numbers.',
      screenText: [],
      vocab: VOCAB,
      section: 'anonymised',
      serviceLine: 'Data',
      offer: null,
      useCases: [],
      resolvedDetections: [{ text: 'Snowflake', source: 'speech', status: 'dismissed' }],
    });
    expect(checkedAnonymised?.questions['review_risk']?.label).toBe(1);
    expect(checkedAnonymised?.questions['contains_customer_identity']?.label).toBe(false);
  });

  it('returns null when there are no labels or no text evidence', () => {
    expect(
      buildKevTrainingRecord({
        transcript: 'Some text',
        screenText: [],
        vocab: VOCAB,
        section: null,
        serviceLine: null,
        offer: null,
        useCases: [],
        resolvedDetections: [],
      }),
    ).toBeNull();

    expect(
      buildKevTrainingRecord({
        transcript: '   ',
        screenText: [],
        vocab: VOCAB,
        section: 'anonymised',
        serviceLine: 'Data',
        offer: null,
        useCases: [],
        resolvedDetections: [],
      }),
    ).toBeNull();
  });
});
