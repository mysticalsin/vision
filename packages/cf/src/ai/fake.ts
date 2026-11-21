import type { Ai, Analysis, AnalyzeInput, Transcription } from '@vision/core';
import { EMBED_DIMENSIONS } from './models.js';

const FAKE_TRANSCRIPT =
  'ACME Logistics automated invoice matching across the accounts payable queue.';
// A run of capitalised words on one line that contains "ACME": "Invoice Matching by ACME Logistics" -> "ACME Logistics".
const ACME_PHRASE = /(?:\b[A-Z][\w&-]*[ \t]+)*\bACME(?:[ \t]+[A-Z][\w&-]*)*/g;

/** FNV-1a, 32 bit. */
function hash(text: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

/** mulberry32: small deterministic PRNG. */
function prng(seed: number): () => number {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Deterministic stand-in for the AI provider (AI_PROVIDER=fake: local dev, e2e). No input is sent anywhere.
 *
 * - transcribe: non-empty audio gives one fixed segment (language `en`) at `startMs`..`startMs + 5000`.
 * - analyze: title is the first line of the first screen text ("Untitled video" if none); summary is the first
 *   200 characters of the transcript text (the `[mm:ss]` prefixes removed); one chapter at 0; service line is the
 *   first vocab service line or null; language `en`; organisations are the first multi-word capitalised phrase
 *   containing ACME in each screen text, source `screen`, customer, merged by name keeping the earliest.
 * - embed: a unit vector of 1024 dimensions seeded by a hash of the text (identical text, identical vector).
 */
export class FakeAi implements Ai {
  async transcribe(audio: ArrayBuffer, startMs: number): Promise<Transcription> {
    if (audio.byteLength === 0) return { language: 'und', segments: [] };
    return {
      language: 'en',
      segments: [{ startMs, endMs: startMs + 5000, text: FAKE_TRANSCRIPT }],
    };
  }

  async analyze(input: AnalyzeInput): Promise<Analysis> {
    const firstScreen = input.screenText[0]?.text.split('\n')[0]?.trim() ?? '';
    const title = (firstScreen || 'Untitled video').slice(0, 200);
    const plain = input.transcript
      .split('\n')
      .map((l) => l.replace(/^\[\d+:\d{2}\]\s*/, ''))
      .join(' ')
      .trim();

    const organizations: Analysis['organizations'] = [];
    for (const s of [...input.screenText].sort((a, b) => a.ms - b.ms)) {
      const name = [...s.text.matchAll(ACME_PHRASE)]
        .map((m) => m[0].replace(/\s+/g, ' '))
        .find((phrase) => phrase.includes(' '));
      if (name && !organizations.some((o) => o.name === name)) {
        organizations.push({ name, source: 'screen', ms: s.ms, isLikelyCustomer: true });
      }
    }

    return {
      title,
      summary: plain.slice(0, 200) || 'No spoken content.',
      chapters: [{ startMs: 0, title }],
      language: 'en',
      serviceLine: input.vocab.serviceLines[0] ?? null,
      offer: null,
      useCases: [],
      newTermSuggestions: [],
      organizations,
    };
  }

  async embed(texts: string[]): Promise<number[][]> {
    return texts.map((text) => {
      const next = prng(hash(text));
      const v = Array.from({ length: EMBED_DIMENSIONS }, () => next() * 2 - 1);
      const norm = Math.sqrt(v.reduce((s, x) => s + x * x, 0));
      return v.map((x) => x / norm);
    });
  }
}
