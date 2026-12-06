import { describe, expect, it, vi } from 'vitest';
import { DECISION_NONE_OPTION, type DecisionQuestion, type DecisionRequest } from '@vision/core';
import {
  DECISION_FALLBACK_MODEL,
  DECISION_MODEL,
  DECISION_OMNI_MODEL,
  FakeDecisionModel,
  HttpKevDecisionModel,
  WorkersAiDecisionModel,
} from '../src/index.js';

const SAMPLE_QUESTIONS: Record<string, DecisionQuestion> = {
  contains_customer_identity: {
    type: 'noul',
    instructions: 'Does this video identify a customer?',
    criteria: { true: 'Yes', false: 'No' },
  },
  service_line: {
    type: 'choice',
    instructions: 'Which service line fits?',
    criteria: { Cloud: null, Data: null, [DECISION_NONE_OPTION]: 'None' },
  },
  review_risk: {
    type: 'score',
    instructions: 'Privacy review risk?',
    criteria: ['Clean', 'Check', 'Sensitive'],
  },
};

const SAMPLE_ANSWERS = {
  answers: {
    contains_customer_identity: { type: 'noul', noul: 0.91 },
    service_line: {
      type: 'choice',
      choice: 'Cloud',
      confidence: 0.84,
      probabilities: { Cloud: 0.88, Data: 0.08, [DECISION_NONE_OPTION]: 0.04 },
    },
    review_risk: {
      type: 'score',
      score: 1.75,
      confidence: 0.8,
      legend: { '0': 'Clean', '1': 'Check', '2': 'Sensitive' },
      probabilities: { '0': 0.05, '1': 0.15, '2': 0.8 },
    },
  },
};

describe('WorkersAiDecisionModel', () => {
  it('calls @cf/cloudflare/clef-flash with data-URL images and parses typed System One answers', async () => {
    const calls: { model: string; input: unknown }[] = [];
    const adapter = new WorkersAiDecisionModel({
      async run(model, input) {
        calls.push({ model, input });
        return SAMPLE_ANSWERS;
      },
    });

    const frame = new Uint8Array([0xff, 0xd8, 0xff, 0xd9]).buffer;
    const res = await adapter.decide({
      state: 'Transcript:\nACME Cloud demo',
      questions: SAMPLE_QUESTIONS,
      images: [frame],
    });

    expect(calls).toHaveLength(1);
    expect(calls[0]!.model).toBe(DECISION_MODEL);
    expect(calls[0]!.input).toEqual({
      model: 'clef-flash',
      state: 'Transcript:\nACME Cloud demo',
      questions: SAMPLE_QUESTIONS,
      images: ['data:image/jpeg;base64,/9j/2Q=='],
    });
    expect(res.model).toBe(DECISION_MODEL);
    expect(res.answers['contains_customer_identity']).toEqual({ type: 'noul', noul: 0.91 });
    expect(res.answers['service_line']).toMatchObject({ type: 'choice', choice: 'Cloud' });
    expect(res.answers['review_risk']).toMatchObject({ type: 'score', score: 1.75 });
  });

  it('routes requests with audio or video clips to @cf/cloudflare/clef-omni with base64 data URLs', async () => {
    const calls: { model: string; input: unknown }[] = [];
    const adapter = new WorkersAiDecisionModel({
      async run(model, input) {
        calls.push({ model, input });
        return SAMPLE_ANSWERS;
      },
    });

    const frame = new Uint8Array([0xff, 0xd8, 0xff, 0xd9]).buffer;
    const mp3 = new Uint8Array([0xff, 0xfb, 0x90, 0x00]).buffer;
    const mp4 = new Uint8Array([0x00, 0x00, 0x00, 0x18]).buffer;

    const res = await adapter.decide({
      state: 'Transcript:\nACME demo',
      questions: SAMPLE_QUESTIONS,
      images: [frame],
      audio: [
        { bytes: mp3, mimeType: 'audio/mpeg', durationMs: 180_000 },
        // Over 300s cap: must be dropped before sending to Clef-omni.
        { bytes: mp3, mimeType: 'audio/mpeg', durationMs: 360_000 },
      ],
      videos: [
        { bytes: mp4, mimeType: 'video/mp4', durationMs: 21_000 },
        // Over 60s cap: must be dropped before sending to Clef-omni.
        { bytes: mp4, mimeType: 'video/mp4', durationMs: 90_000 },
      ],
    });

    expect(calls).toHaveLength(1);
    expect(calls[0]!.model).toBe(DECISION_OMNI_MODEL);
    expect(calls[0]!.input).toEqual({
      model: 'clef-omni',
      state: 'Transcript:\nACME demo',
      questions: SAMPLE_QUESTIONS,
      images: ['data:image/jpeg;base64,/9j/2Q=='],
      audio: ['data:audio/mpeg;base64,//uQAA=='],
      videos: ['data:video/mp4;base64,AAAAGA=='],
    });
    expect(res.model).toBe(DECISION_OMNI_MODEL);
  });

  it('falls back from clef-omni media -> clef-flash vision -> clef vision -> text-only when media fails', async () => {
    const attempted: {
      model: string;
      payloadModel: string;
      hasImages: boolean;
      hasAudio: boolean;
    }[] = [];
    const adapter = new WorkersAiDecisionModel({
      async run(model, input) {
        const rec = input as Record<string, unknown>;
        attempted.push({
          model,
          payloadModel: String(rec['model']),
          hasImages: Array.isArray(rec['images']),
          hasAudio: Array.isArray(rec['audio']),
        });
        if (Array.isArray(rec['audio']) || Array.isArray(rec['images'])) {
          throw new Error('media decoding failed');
        }
        return SAMPLE_ANSWERS;
      },
    });

    const frame = new Uint8Array([1, 2, 3]).buffer;
    const mp3 = new Uint8Array([4, 5, 6]).buffer;
    const res = await adapter.decide({
      state: 'Transcript:\nHello',
      questions: SAMPLE_QUESTIONS,
      images: [frame],
      audio: [{ bytes: mp3, mimeType: 'audio/mpeg', durationMs: 10_000 }],
    });

    expect(attempted).toEqual([
      { model: DECISION_OMNI_MODEL, payloadModel: 'clef-omni', hasImages: true, hasAudio: true },
      { model: DECISION_MODEL, payloadModel: 'clef-flash', hasImages: true, hasAudio: false },
      { model: DECISION_FALLBACK_MODEL, payloadModel: 'clef', hasImages: true, hasAudio: false },
      { model: DECISION_MODEL, payloadModel: 'clef-flash', hasImages: false, hasAudio: false },
    ]);
    expect(res.model).toBe(DECISION_MODEL);
  });

  it('falls back across clef-flash -> clef-omni -> clef -> text-only when images fail', async () => {
    const attempted: { model: string; hasImages: boolean; payloadModel: string }[] = [];
    const adapter = new WorkersAiDecisionModel({
      async run(model, input) {
        const rec = input as Record<string, unknown>;
        attempted.push({
          model,
          hasImages: Array.isArray(rec['images']),
          payloadModel: String(rec['model']),
        });
        if (Array.isArray(rec['images'])) throw new Error('image decoding failed');
        return SAMPLE_ANSWERS;
      },
    });

    const frame = new Uint8Array([1, 2, 3]).buffer;
    const res = await adapter.decide({
      state: 'Transcript:\nHello',
      questions: SAMPLE_QUESTIONS,
      images: [frame],
    });

    expect(attempted).toEqual([
      { model: DECISION_MODEL, hasImages: true, payloadModel: 'clef-flash' },
      { model: DECISION_OMNI_MODEL, hasImages: true, payloadModel: 'clef-omni' },
      { model: DECISION_FALLBACK_MODEL, hasImages: true, payloadModel: 'clef' },
      { model: DECISION_MODEL, hasImages: false, payloadModel: 'clef-flash' },
    ]);
    expect(res.model).toBe(DECISION_MODEL);
    expect(res.answers['contains_customer_identity']).toEqual({ type: 'noul', noul: 0.91 });
  });

  it('skips duplicate vision retries when no images are passed', async () => {
    const models: string[] = [];
    const adapter = new WorkersAiDecisionModel({
      async run(model) {
        models.push(model);
        throw new Error('upstream unavailable');
      },
    });

    await expect(adapter.decide({ state: 'Text', questions: SAMPLE_QUESTIONS })).rejects.toThrow(
      'upstream unavailable',
    );
    expect(models).toEqual([DECISION_MODEL, DECISION_OMNI_MODEL, DECISION_FALLBACK_MODEL]);
  });
});

describe('HttpKevDecisionModel', () => {
  it('posts text-only System One requests to /v1/systemone with Bearer auth and redirect: error', async () => {
    const seen: { url: string; init: RequestInit }[] = [];
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      seen.push({ url: String(input), init: init ?? {} });
      return new Response(JSON.stringify({ model: 'kev-4b-vision-v1', ...SAMPLE_ANSWERS }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    });

    const adapter = new HttpKevDecisionModel({
      endpoint: 'https://mantu--kev-serve.modal.run/',
      apiKey: 'secret-kev-key-123456',
      model: 'kev-4b-vision-v1',
      fetchImpl: fetchMock as unknown as typeof fetch,
    });

    const req: DecisionRequest = {
      state: 'Transcript:\nACME Cloud demo',
      questions: SAMPLE_QUESTIONS,
      images: [new Uint8Array([1, 2, 3]).buffer],
    };
    const res = await adapter.decide(req);

    expect(seen).toHaveLength(1);
    expect(seen[0]!.url).toBe('https://mantu--kev-serve.modal.run/v1/systemone');
    expect(seen[0]!.init.redirect).toBe('error');
    expect((seen[0]!.init.headers as Record<string, string>)['Authorization']).toBe(
      'Bearer secret-kev-key-123456',
    );
    const body = JSON.parse(String(seen[0]!.init.body)) as Record<string, unknown>;
    expect(body).toEqual({
      state: 'Transcript:\nACME Cloud demo',
      model: 'kev-4b-vision-v1',
      questions: SAMPLE_QUESTIONS,
    });
    expect(body['images']).toBeUndefined();
    expect(res.model).toBe('kev-4b-vision-v1');
    expect(res.answers['contains_customer_identity']).toEqual({ type: 'noul', noul: 0.91 });
  });

  it('throws a sanitized status error on non-2xx responses without echoing body or apiKey', async () => {
    const fetchMock = vi.fn(async () => new Response('sensitive-internal-trace', { status: 503 }));
    const adapter = new HttpKevDecisionModel({
      endpoint: 'https://mantu--kev-serve.modal.run/v1/systemone',
      apiKey: 'secret-kev-key-123456',
      fetchImpl: fetchMock as unknown as typeof fetch,
    });

    const err = await adapter
      .decide({ state: 'Hello', questions: SAMPLE_QUESTIONS })
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(Error);
    expect((err as Error).message).toBe('Decision endpoint returned HTTP 503');
    expect((err as Error).message).not.toContain('secret-kev-key-123456');
    expect((err as Error).message).not.toContain('sensitive-internal-trace');
  });
});

describe('FakeDecisionModel', () => {
  it('deterministically scores customer triage, taxonomy choices, and vendor vs customer orgs', async () => {
    const fake = new FakeDecisionModel();
    const res = await fake.decide({
      state: 'Transcript:\nWe built a Cloud solution for ACME Logistics using Snowflake.',
      questions: {
        ...SAMPLE_QUESTIONS,
        org_0: {
          type: 'noul',
          instructions: 'In this video, is "ACME Logistics" (mentioned in speech) a customer?',
        },
        org_1: {
          type: 'noul',
          instructions: 'In this video, is "Snowflake" (mentioned in speech) a customer?',
        },
      },
    });

    expect(res.model).toBe('fake-decision');
    expect(res.answers['contains_customer_identity']).toEqual({ type: 'noul', noul: 0.85 });
    expect(res.answers['service_line']).toMatchObject({ type: 'choice', choice: 'Cloud' });
    expect(res.answers['review_risk']).toMatchObject({ type: 'score', score: 2 });
    expect(res.answers['org_0']).toEqual({ type: 'noul', noul: 0.82 });
    expect(res.answers['org_1']).toEqual({ type: 'noul', noul: 0.08 });
  });
});
