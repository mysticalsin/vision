import type { AnalyzeInput } from '@vision/core';
import { describe, expect, it } from 'vitest';
import { FakeAi } from '../src/ai/fake.js';

const input: AnalyzeInput = {
  transcript: '[00:00] This demo shows how ACME Logistics automated invoice matching.',
  screenText: [
    { ms: 2000, text: 'ACME Logistics Dashboard\nQ3 report' },
    { ms: 9000, text: 'Invoice Matching by ACME Logistics' },
  ],
  frames: [],
  vocab: { serviceLines: ['Data & AI', 'Cloud'], offers: [], useCases: [] },
};

describe('FakeAi', () => {
  const ai = new FakeAi();

  it('transcribes non-empty audio into one fixed segment at the offset', async () => {
    expect(await ai.transcribe(new Uint8Array([1]).buffer, 10_000)).toEqual({
      language: 'en',
      segments: [
        {
          startMs: 10_000,
          endMs: 15_000,
          text: 'This demo shows how ACME Logistics automated invoice matching.',
        },
      ],
    });
  });

  it('does not call the sample a demo', async () => {
    const out = await ai.transcribe(new Uint8Array([1]).buffer, 0);
    const text = out.segments.map((segment) => segment.text).join(' ');
    expect(text).not.toMatch(/\bdemo\b/i);
    expect(text).not.toMatch(/\bbeta\b/i);
    expect(text.toLowerCase()).toContain('automated invoice matching');
  });

  it('transcribes empty audio to und', async () => {
    expect(await ai.transcribe(new ArrayBuffer(0), 0)).toEqual({ language: 'und', segments: [] });
  });

  it('analyses deterministically from the first screen text and transcript', async () => {
    const out = await ai.analyze(input);
    expect(out).toEqual(await ai.analyze(input));
    expect(out.title).toBe('ACME Logistics Dashboard');
    expect(out.summary).toBe('This demo shows how ACME Logistics automated invoice matching.');
    expect(out.chapters).toEqual([{ startMs: 0, title: 'ACME Logistics Dashboard' }]);
    expect(out.serviceLine).toBe('Data & AI');
    expect(out.language).toBe('en');
    expect(out.organizations).toEqual([
      { name: 'ACME Logistics Dashboard', source: 'screen', ms: 2000, isLikelyCustomer: true },
      { name: 'ACME Logistics', source: 'screen', ms: 9000, isLikelyCustomer: true },
    ]);
  });

  it('falls back to a placeholder title and null service line', async () => {
    const out = await ai.analyze({
      transcript: '',
      screenText: [],
      frames: [],
      vocab: { serviceLines: [], offers: [], useCases: [] },
    });
    expect(out.title).toBe('Untitled video');
    expect(out.serviceLine).toBeNull();
    expect(out.organizations).toEqual([]);
  });

  it('truncates the summary to 200 characters of transcript text', async () => {
    const out = await ai.analyze({ ...input, transcript: '[00:00] ' + 'w'.repeat(500) });
    expect(out.summary).toBe('w'.repeat(200));
  });

  it('embeds identical texts identically as 1024-d unit vectors', async () => {
    const [a, b, c] = await ai.embed(['alpha', 'alpha', 'beta']);
    expect(a).toEqual(b);
    expect(a).not.toEqual(c);
    expect(a).toHaveLength(1024);
    const norm = Math.sqrt(a!.reduce((s, x) => s + x * x, 0));
    expect(norm).toBeCloseTo(1, 6);
  });
});
