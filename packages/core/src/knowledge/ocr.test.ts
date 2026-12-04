import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  LOW_OCR_CONFIDENCE,
  OCR_LANGUAGES,
  chooseOcrLanguage,
  languageAfterDetection,
  ocrFacts,
} from './ocr.js';

describe('ocr cutoff', () => {
  it('stores a user-supplied fraction and does not flag from that number', () => {
    expect(LOW_OCR_CONFIDENCE).toBe(80);
    const lowScore = ocrFacts(79, [{ page: 1, confidence: 79 }], false);
    const highScore = ocrFacts(80, [{ page: 1, confidence: 80 }], false);
    expect(lowScore).toMatchObject({
      source: 'user',
      confidence: 0.79,
      low: false,
      pages: [{ page: 1, confidence: 0.79 }],
    });
    expect(highScore.low).toBe(lowScore.low);
    expect(ocrFacts(0, [{ page: 1, confidence: 0 }], false).low).toBe(false);
    expect(ocrFacts(100, [{ page: 1, confidence: 100 }], false)).toMatchObject({
      confidence: 1,
      low: false,
      pages: [{ page: 1, confidence: 1 }],
    });
    expect(ocrFacts(-4, [{ page: 1, confidence: 250 }], false)).toMatchObject({
      confidence: 0,
      pages: [{ page: 1, confidence: 1 }],
    });
    expect(ocrFacts(0.25, [{ page: 1, confidence: 0.5 }], false)).toMatchObject({
      confidence: 0.25,
      pages: [{ page: 1, confidence: 0.5 }],
    });
    expect(
      ocrFacts(90, [{ page: 1, confidence: 40 }], false, {
        language: null,
        script: null,
        undetected: true,
      }).low,
    ).toBe(true);
  });

  it('does not call a failed script detection English', () => {
    expect(languageAfterDetection({ detected: false, text: 'Москва' })).toEqual({
      language: null,
      script: null,
      undetected: true,
    });
    expect(
      languageAfterDetection({
        detected: true,
        script: 'Latin',
        text: 'The harbour proposal is ready for the regional review today.',
      }).language,
    ).toBe('eng');
    expect(
      languageAfterDetection({
        detected: true,
        script: 'Latin',
        text: 'La proposition régionale du port est prête pour la revue de ce jour.',
      }).language,
    ).toBe('fra');
  });
});

describe('ocr language', () => {
  it('guesses English, French, Portuguese, and Japanese from the text', () => {
    expect(
      chooseOcrLanguage({
        script: 'Latin',
        text: 'The harbour proposal is ready for the regional review today.',
      }),
    ).toBe('eng');
    expect(
      chooseOcrLanguage({
        script: 'Latin',
        text: 'La proposition régionale du port est prête pour la revue de ce jour.',
      }),
    ).toBe('fra');
    expect(
      chooseOcrLanguage({
        script: 'Latin',
        text: 'A proposta regional do porto está pronta para a revisão de hoje.',
      }),
    ).toBe('por');
    expect(
      chooseOcrLanguage({
        script: 'Japanese',
        text: '港の提案は本日の地域レビューの準備ができています。',
      }),
    ).toBe('jpn');
    expect(OCR_LANGUAGES).toContain('eng');
    expect(OCR_LANGUAGES).toContain('fra');
    expect(OCR_LANGUAGES).toContain('por');
    expect(OCR_LANGUAGES).toContain('jpn');
    expect(OCR_LANGUAGES).not.toContain('osd');
    const manifest = JSON.parse(
      readFileSync(
        join(dirname(fileURLToPath(import.meta.url)), '../../../../scripts/tessdata.manifest.json'),
        'utf8',
      ),
    ) as { files: { name: string; size: number }[] };
    const shipped = manifest.files.map((file) => file.name.replace(/\.traineddata\.gz$/, ''));
    expect(shipped.filter((name) => name !== 'osd').sort()).toEqual([...OCR_LANGUAGES].sort());
    expect(shipped).toContain('osd');
    expect(manifest.files).toHaveLength(124);
    expect(manifest.files.reduce((sum, file) => sum + file.size, 0)).toBe(210_201_128);
  });
});
