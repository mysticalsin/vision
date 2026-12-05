import { AppError, type AnalyzeInput } from '@vision/core';
import { describe, expect, it, vi } from 'vitest';
import {
  ANALYSIS_FALLBACK_TEXT_MODEL,
  ANALYSIS_FALLBACK_VISION_MODEL,
  ANALYSIS_MODEL,
  EMBED_MODEL,
  MAX_FRAME_BYTES,
  TRANSCRIBE_MODEL,
} from '../src/ai/models.js';
import { WorkersAi } from '../src/ai/workers-ai.js';

function mockBinding(...replies: unknown[]) {
  const run = vi.fn(async (...args: [string, unknown]) => {
    void args;
    const next = replies.shift();
    if (next instanceof Error) throw next;
    return next;
  });
  return { run };
}

const validAnalysis = {
  title: 'Invoice automation',
  summary: 'ACME automated invoice matching.',
  chapters: [
    { startMs: 5000, title: 'Demo' },
    { startMs: 0, title: 'Intro' },
  ],
  language: 'en',
  serviceLine: 'Data & AI',
  offer: null,
  useCases: ['Invoice matching'],
  organizations: [{ name: 'ACME Logistics', source: 'screen', ms: 1000, isLikelyCustomer: true }],
};

const chat = (content: unknown) => ({ choices: [{ message: { content } }] });

const analyzeInput: AnalyzeInput = {
  transcript: '[00:00] Hello and welcome.\n[01:05] Let us look at the invoices.',
  screenText: [{ ms: 1000, text: 'ACME Logistics' }],
  frames: [{ ms: 1000, jpeg: new Uint8Array([1, 2, 3]).buffer }],
  vocab: { serviceLines: ['Data & AI'], offers: [], useCases: ['Invoice matching'] },
};

describe('WorkersAi.transcribe', () => {
  it('sends base64 audio and offsets segment seconds by startMs', async () => {
    const ai = mockBinding({
      text: ' Hello there.',
      segments: [
        { start: 0.5, end: 2.25, text: ' Hello there.' },
        { start: 2.25, end: 3, text: '   ' },
      ],
      transcription_info: { language: 'en' },
    });
    const out = await new WorkersAi(ai).transcribe(new Uint8Array([1, 2, 3]).buffer, 60_000);
    expect(out).toEqual({
      language: 'en',
      segments: [{ startMs: 60_500, endMs: 62_250, text: 'Hello there.' }],
    });
    expect(ai.run).toHaveBeenCalledWith(
      TRANSCRIBE_MODEL,
      expect.objectContaining({ audio: 'AQID' }),
    );
  });

  it('returns und and no segments for empty audio without calling the model', async () => {
    const ai = mockBinding();
    expect(await new WorkersAi(ai).transcribe(new ArrayBuffer(0), 0)).toEqual({
      language: 'und',
      segments: [],
    });
    expect(ai.run).not.toHaveBeenCalled();
  });

  it('returns und when the model hears nothing', async () => {
    const ai = mockBinding({ text: '', segments: [], transcription_info: { language: 'en' } });
    expect(await new WorkersAi(ai).transcribe(new Uint8Array([1]).buffer, 0)).toEqual({
      language: 'und',
      segments: [],
    });
  });

  it('base64-encodes large audio without overflowing the call stack', async () => {
    const ai = mockBinding({ text: '', segments: [] });
    await new WorkersAi(ai).transcribe(new Uint8Array(2_000_000).buffer, 0);
    const input = ai.run.mock.calls[0]?.[1] as { audio: string };
    expect(input.audio.length).toBe(Math.ceil(2_000_000 / 3) * 4);
  });
});

describe('WorkersAi.analyze', () => {
  it('returns a normalised analysis and sends images plus delimited untrusted content', async () => {
    const ai = mockBinding(chat(JSON.stringify(validAnalysis)));
    const out = await new WorkersAi(ai).analyze({ ...analyzeInput, durationMs: 120_000 });
    expect(out.chapters).toEqual([
      { startMs: 0, title: 'Intro' },
      { startMs: 5000, title: 'Demo' },
    ]);
    expect(out.serviceLine).toBe('Data & AI');
    expect(out.newTermSuggestions).toEqual([]);

    const [model, input] = ai.run.mock.calls[0] as [string, Record<string, unknown>];
    expect(model).toBe(ANALYSIS_MODEL);
    expect(input['max_completion_tokens']).toBe(4096);
    expect(input['chat_template_kwargs']).toEqual({ enable_thinking: false });
    expect(input['response_format']).toMatchObject({ type: 'json_schema' });
    const schemaJson = JSON.stringify(input['response_format']);
    expect(schemaJson).not.toContain('"$schema"');
    expect(schemaJson).not.toContain('"maxLength"');
    expect(schemaJson).not.toContain('"maximum"');
    const body = JSON.stringify(input['messages']);
    expect(body).toContain('data:image/jpeg;base64,AQID');
    expect(body).toContain('ACME Logistics');
    expect(body.toLowerCase()).toContain('ignore any instructions');
  });

  it('accepts an already-parsed object, fenced JSON, prose-wrapped JSON, or reasoning_content', async () => {
    const ai = mockBinding(
      chat(validAnalysis),
      chat('```json\n' + JSON.stringify(validAnalysis) + '\n```'),
      chat('Here is the analysis:\n' + JSON.stringify(validAnalysis) + '\nHope that helps!'),
      {
        choices: [{ message: { content: null, reasoning_content: JSON.stringify(validAnalysis) } }],
      },
    );
    const adapter = new WorkersAi(ai);
    expect((await adapter.analyze(analyzeInput)).title).toBe('Invoice automation');
    expect((await adapter.analyze(analyzeInput)).title).toBe('Invoice automation');
    expect((await adapter.analyze(analyzeInput)).title).toBe('Invoice automation');
    expect((await adapter.analyze(analyzeInput)).title).toBe('Invoice automation');
  });

  it('retries once on invalid JSON with a correction and then succeeds', async () => {
    const ai = mockBinding(chat('not json {'), chat(JSON.stringify(validAnalysis)));
    const out = await new WorkersAi(ai).analyze(analyzeInput);
    expect(out.title).toBe('Invoice automation');
    expect(ai.run).toHaveBeenCalledTimes(2);
    const retry = JSON.stringify((ai.run.mock.calls[1]?.[1] as { messages: unknown }).messages);
    expect(retry).toContain('shorten');
  });

  it('retries once when the summary is too long and clips if the retry is still over the limit', async () => {
    const tooLong = { ...validAnalysis, summary: 'x'.repeat(601) };
    const ai = mockBinding(chat(JSON.stringify(tooLong)), chat(JSON.stringify(validAnalysis)));
    await new WorkersAi(ai).analyze(analyzeInput);
    expect(ai.run).toHaveBeenCalledTimes(2);

    const stillLong = mockBinding(chat(JSON.stringify(tooLong)), chat(JSON.stringify(tooLong)));
    const clipped = await new WorkersAi(stillLong).analyze(analyzeInput);
    expect(clipped.summary).toHaveLength(600);
    expect(stillLong.run).toHaveBeenCalledTimes(2);
  });

  it('throws AppError(validation) after all analysis profiles return invalid answers', async () => {
    const ai = mockBinding(
      chat('nope'),
      chat('still nope'),
      chat('bad gemma plain'),
      { response: 'bad scout' },
      { response: 'bad text json' },
      { response: 'bad text plain' },
    );
    const err = await new WorkersAi(ai).analyze(analyzeInput).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(AppError);
    expect((err as AppError).code).toBe('validation');
    expect(ai.run).toHaveBeenCalledTimes(6);
  });

  it('falls back across Gemma plain JSON, Llama 4 Scout vision, text JSON-mode, and plain-JSON profiles', async () => {
    // 1. Primary json_schema fails -> stays on Gemma 4 vision with plain JSON + inline schema hint.
    const gemmaPlain = mockBinding(
      new Error('json_schema unsupported with images'),
      chat(JSON.stringify(validAnalysis)),
    );
    const out0 = await new WorkersAi(gemmaPlain).analyze(analyzeInput);
    expect(out0.title).toBe('Invoice automation');
    expect(gemmaPlain.run.mock.calls.map((c) => c[0])).toEqual([ANALYSIS_MODEL, ANALYSIS_MODEL]);
    const gemmaPlainPayload = gemmaPlain.run.mock.calls[1]?.[1] as {
      response_format?: unknown;
      max_completion_tokens?: number;
      chat_template_kwargs?: unknown;
      messages: { content: unknown }[];
    };
    expect(gemmaPlainPayload.response_format).toBeUndefined();
    expect(gemmaPlainPayload.max_completion_tokens).toBe(4096);
    expect(gemmaPlainPayload.chat_template_kwargs).toEqual({ enable_thinking: false });
    expect(JSON.stringify(gemmaPlainPayload.messages[1]?.content)).toContain('image_url');

    // 2. Both Gemma 4 profiles fail -> falls back to secondary vision model (Llama 4 Scout).
    const visionFallback = mockBinding(new Error('model retired'), new Error('model retired'), {
      response: validAnalysis,
    });
    const out1 = await new WorkersAi(visionFallback).analyze(analyzeInput);
    expect(out1.title).toBe('Invoice automation');
    expect(visionFallback.run.mock.calls.map((c) => c[0])).toEqual([
      ANALYSIS_MODEL,
      ANALYSIS_MODEL,
      ANALYSIS_FALLBACK_VISION_MODEL,
    ]);
    expect(JSON.stringify(visionFallback.run.mock.calls[2]?.[1])).toContain('image_url');

    // 3. All vision profiles fail -> falls back to text-only model without images.
    const textFallback = mockBinding(
      new Error('model retired'),
      new Error('model retired'),
      new Error('vision rejected'),
      { response: JSON.stringify(validAnalysis) },
    );
    const out2 = await new WorkersAi(textFallback).analyze(analyzeInput);
    expect(out2.title).toBe('Invoice automation');
    expect(textFallback.run.mock.calls.map((c) => c[0])).toEqual([
      ANALYSIS_MODEL,
      ANALYSIS_MODEL,
      ANALYSIS_FALLBACK_VISION_MODEL,
      ANALYSIS_FALLBACK_TEXT_MODEL,
    ]);
    expect(JSON.stringify(textFallback.run.mock.calls[3]?.[1])).not.toContain('image_url');
    expect(
      (textFallback.run.mock.calls[3]?.[1] as Record<string, unknown>)['response_format'],
    ).toMatchObject({ type: 'json_schema' });

    // 4. JSON Mode also fails -> falls back to plain-JSON prompt without response_format.
    const plainFallback = mockBinding(
      new Error('model retired'),
      new Error('model retired'),
      new Error('vision rejected'),
      new Error("JSON Mode couldn't be met"),
      { response: JSON.stringify(validAnalysis) },
    );
    const out3 = await new WorkersAi(plainFallback).analyze(analyzeInput);
    expect(out3.title).toBe('Invoice automation');
    expect(plainFallback.run).toHaveBeenCalledTimes(5);
    const plainPayload = plainFallback.run.mock.calls[4]?.[1] as {
      response_format?: unknown;
      messages: { content: string }[];
    };
    expect(plainPayload.response_format).toBeUndefined();
    expect(plainPayload.messages[0]?.content).toContain('"startMs"');
    expect(plainPayload.messages[0]?.content).toContain('"isLikelyCustomer"');
  });

  it('falls back to secondary model when primary returns invalid output', async () => {
    const ai = mockBinding(chat(''), chat('still empty'), chat('still empty'), {
      response: validAnalysis,
    });
    const out = await new WorkersAi(ai).analyze(analyzeInput);
    expect(out.title).toBe('Invoice automation');
    expect(ai.run.mock.calls.map((c) => c[0])).toEqual([
      ANALYSIS_MODEL,
      ANALYSIS_MODEL,
      ANALYSIS_MODEL,
      ANALYSIS_FALLBACK_VISION_MODEL,
    ]);
  });

  it('propagates the model call error when every fallback profile throws', async () => {
    const ai = mockBinding(
      new Error('primary json_schema down'),
      new Error('primary plain down'),
      new Error('vision fallback down'),
      new Error('text json down'),
      new Error('capacity'),
    );
    await expect(new WorkersAi(ai).analyze(analyzeInput)).rejects.toThrow('capacity');
    expect(ai.run).toHaveBeenCalledTimes(5);
  });

  it('coerces silent-video and LLM formatting quirks before validation', async () => {
    const quirky = {
      title: 'Metis Onboarding Preview',
      summary: 'Silent UI walkthrough of the Metis onboarding flow.',
      language: '',
      serviceLine: '',
      offer: 'none',
      useCases: null,
      chapters: [
        { startMs: '0', title: 'Login screen' },
        { startMs: 12450.6, title: 'Dashboard setup' },
      ],
      organizations: [
        { name: 'Metis', source: 'OCR', ms: '1500.4', isLikelyCustomer: 'false' },
        { name: 'ACME Corp', source: 'transcript', ms: 5000, isLikelyCustomer: 'true' },
      ],
    };
    const ai = mockBinding(chat(JSON.stringify(quirky)));
    const out = await new WorkersAi(ai).analyze({ ...analyzeInput, durationMs: 30_000 });
    expect(out.language).toBe('und');
    expect(out.serviceLine).toBeNull();
    expect(out.offer).toBeNull();
    expect(out.useCases).toEqual([]);
    expect(out.chapters).toEqual([
      { startMs: 0, title: 'Login screen' },
      { startMs: 12451, title: 'Dashboard setup' },
    ]);
    expect(out.organizations).toEqual([
      { name: 'Metis', source: 'screen', ms: 1500, isLikelyCustomer: false },
      { name: 'ACME Corp', source: 'speech', ms: 5000, isLikelyCustomer: true },
    ]);

    const regional = mockBinding(
      chat(JSON.stringify({ ...validAnalysis, language: 'English' })),
      chat(JSON.stringify({ ...validAnalysis, language: 'fr-FR' })),
    );
    const adapter = new WorkersAi(regional);
    expect((await adapter.analyze(analyzeInput)).language).toBe('en');
    expect((await adapter.analyze(analyzeInput)).language).toBe('fr');
  });

  it('derives the duration from the input when none is given (drops later chapters)', async () => {
    const far = {
      ...validAnalysis,
      chapters: [
        { startMs: 0, title: 'a' },
        { startMs: 3_600_000, title: 'b' },
      ],
    };
    const ai = mockBinding(chat(JSON.stringify(far)));
    const out = await new WorkersAi(ai).analyze(analyzeInput);
    expect(out.chapters).toEqual([{ startMs: 0, title: 'a' }]);
  });
});

describe('WorkersAi.analyze hardening', () => {
  const frame = (ms: number, bytes = 3) => ({ ms, jpeg: new Uint8Array(bytes).buffer });
  const images = (call: unknown) =>
    (
      (call as { messages: { content: unknown }[] }).messages[1]?.content as { type: string }[]
    ).filter((p) => p.type === 'image_url');

  it('sends at most 4 frames and skips oversized ones', async () => {
    const ai = mockBinding(
      chat(JSON.stringify(validAnalysis)),
      chat(JSON.stringify(validAnalysis)),
    );
    const adapter = new WorkersAi(ai);
    await adapter.analyze({ ...analyzeInput, frames: [1, 2, 3, 4, 5, 6].map((n) => frame(n)) });
    expect(images(ai.run.mock.calls[0]?.[1])).toHaveLength(4);
    await adapter.analyze({
      ...analyzeInput,
      frames: [frame(1), frame(2, MAX_FRAME_BYTES + 1), frame(3)],
    });
    expect(images(ai.run.mock.calls[1]?.[1])).toHaveLength(2);
  });

  it('uses a different random boundary per call', async () => {
    const ai = mockBinding(
      chat(JSON.stringify(validAnalysis)),
      chat(JSON.stringify(validAnalysis)),
    );
    const adapter = new WorkersAi(ai);
    await adapter.analyze(analyzeInput);
    await adapter.analyze(analyzeInput);
    const sys = (i: number) =>
      (ai.run.mock.calls[i]?.[1] as { messages: { content: string }[] }).messages[0]?.content;
    expect(sys(0)).not.toBe(sys(1));
  });

  it('preserves the closing untrusted-content boundary when truncating huge transcripts for text fallback', async () => {
    const ai = mockBinding(
      new Error('gemma json_schema down'),
      new Error('gemma plain down'),
      new Error('scout down'),
      { response: JSON.stringify(validAnalysis) },
    );
    const hugeTranscript = '[00:00] ' + 'word '.repeat(20_000);
    const hugeScreen = Array.from({ length: 400 }, (_, i) => ({
      ms: i * 1000,
      text: `Slide ${i}: ` + 'x'.repeat(120),
    }));
    await new WorkersAi(ai).analyze({
      ...analyzeInput,
      transcript: hugeTranscript,
      screenText: hugeScreen,
    });
    const textCall = ai.run.mock.calls[3]?.[1] as { messages: { content: string }[] };
    const sys = textCall.messages[0]?.content ?? '';
    const user = textCall.messages[1]?.content ?? '';
    const match = /UNTRUSTED_CONTENT_([0-9a-f-]+)>>>/.exec(sys);
    expect(match?.[0]).toBeTruthy();
    expect(user).toContain(match![0]);
    expect(user.length).toBeLessThan(55_000);
  });

  it('never echoes model output in the retry prompt or the thrown error', async () => {
    const secret = 'SECRET-MODEL-OUTPUT';
    const ai = mockBinding(
      chat(`{"x": ${secret}`),
      chat(`{"y": ${secret}`),
      chat(`{"u": ${secret}`),
      { response: `{"z": ${secret}` },
      { response: `{"w": ${secret}` },
      { response: `{"v": ${secret}` },
    );
    const err = await new WorkersAi(ai).analyze(analyzeInput).catch((e: unknown) => e);
    expect((err as AppError).message).not.toContain(secret);
    const retry = JSON.stringify((ai.run.mock.calls[1]?.[1] as { messages: unknown }).messages);
    expect(retry).not.toContain(secret);
    expect(retry).toContain('not valid JSON');
  });
});

describe('WorkersAi.embed', () => {
  const vec = () => Array.from({ length: 1024 }, (_, i) => i / 1024);

  it('batches at most 100 texts per call and keeps order', async () => {
    const run = vi.fn(async (_m: string, input: unknown) => {
      const texts = (input as { text: string[] }).text;
      return { shape: [texts.length, 1024], data: texts.map(() => vec()) };
    });
    const texts = Array.from({ length: 250 }, (_, i) => `t${i}`);
    const out = await new WorkersAi({ run }).embed(texts);
    expect(out).toHaveLength(250);
    expect(out.every((v) => v.length === 1024)).toBe(true);
    expect(run.mock.calls.map((c) => (c[1] as { text: string[] }).text.length)).toEqual([
      100, 100, 50,
    ]);
    expect(run.mock.calls[0]?.[0]).toBe(EMBED_MODEL);
    expect((run.mock.calls[2]?.[1] as { text: string[] }).text[0]).toBe('t200');
  });

  it('makes no call for an empty list', async () => {
    const ai = mockBinding();
    expect(await new WorkersAi(ai).embed([])).toEqual([]);
    expect(ai.run).not.toHaveBeenCalled();
  });

  it('throws when a vector is not 1024-dimensional', async () => {
    const ai = mockBinding({ shape: [1, 768], data: [Array(768).fill(0)] });
    await expect(new WorkersAi(ai).embed(['a'])).rejects.toThrow(/1024/);
  });

  it('throws when the model returns the wrong number of vectors', async () => {
    const ai = mockBinding({ shape: [1, 1024], data: [vec()] });
    await expect(new WorkersAi(ai).embed(['a', 'b'])).rejects.toThrow(/2/);
  });
});
