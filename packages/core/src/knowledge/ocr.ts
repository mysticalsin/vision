/**
 * Facts about text the user supplied from the browser's OCR.
 * The server does not run recognition and does not treat the confidence as its own measurement.
 */

import { franc } from 'franc';
import { OCR_LANGUAGE_SET } from './ocr-languages.js';

export { OCR_LANGUAGES } from './ocr-languages.js';

/** The review screen flags a page under this, out of 100. The stored item does not. */
export const LOW_OCR_CONFIDENCE = 80;

/**
 * Stored OCR confidence is a fraction from 0 to 1. A number above 1 is the
 * 0-100 score the browser already posts: divide by 100, then clamp. A
 * negative number becomes 0. The result does not accept, reject, or flag the item.
 */
export function clampOcrConfidence(value: number): number {
  if (!Number.isFinite(value)) return 0;
  const unit = value > 1 ? value / 100 : value;
  if (unit < 0) return 0;
  if (unit > 1) return 1;
  return unit;
}

/** A text layer shorter than this is treated as a scan. */
const MIN_TEXT_LAYER_CHARS = 20;

export interface OcrPageFact {
  page: number;
  confidence: number;
  /** Tesseract script name, when this page was recognised. */
  script?: string | null;
  /** Hosted language code, when this page was recognised. Null means it was not detected. */
  language?: string | null;
}

export interface OcrFacts {
  derived: true;
  /** The person supplied the text and the confidence. The server did not measure them. */
  source: 'user';
  confidence: number;
  corrected: boolean;
  /** True only when language detection did not produce a language. Confidence does not set this. */
  low: boolean;
  /** Hosted language code. Null means detection did not produce one. */
  language: string | null;
  /** Tesseract script name. Null when detection did not produce one. */
  script: string | null;
  /** Present and false only when script detection or the model load did not produce a language. */
  detected?: false;
  pages: OcrPageFact[];
}

/** Letters and digits only. Whitespace and punctuation do not make a text layer usable. */
export function textLayerUsable(text: string): boolean {
  const letters = text.match(/\p{L}|\p{N}/gu);
  return (letters?.length ?? 0) >= MIN_TEXT_LAYER_CHARS;
}

/** First recognition pass for a script, before the text can name a language. */
const SCRIPT_BOOTSTRAP: Readonly<Record<string, string>> = {
  Latin: 'eng',
  Fraktur: 'deu',
  Cyrillic: 'rus',
  Arabic: 'ara',
  Han: 'chi_sim',
  Hangul: 'kor',
  Hiragana: 'jpn',
  Katakana: 'jpn',
  Japanese: 'jpn',
  Greek: 'ell',
  Hebrew: 'heb',
  Devanagari: 'hin',
  Thai: 'tha',
  Armenian: 'hye',
  Georgian: 'kat',
  Bengali: 'ben',
  Gujarati: 'guj',
  Gurmukhi: 'pan',
  Kannada: 'kan',
  Malayalam: 'mal',
  Myanmar: 'mya',
  Oriya: 'ori',
  Sinhala: 'sin',
  Tamil: 'tam',
  Telugu: 'tel',
  Khmer: 'khm',
  Lao: 'lao',
  Tibetan: 'bod',
  Ethiopic: 'amh',
  Syriac: 'syr',
  Cherokee: 'chr',
  Canadian_Aboriginal: 'iku',
};

/** franc's names for Chinese, which Tesseract splits into two files. */
const FRANC_TO_TESS: Readonly<Record<string, string>> = {
  cmn: 'chi_sim',
  zho: 'chi_sim',
  yue: 'chi_tra',
};

function hosted(code: string | undefined): code is string {
  return code !== undefined && OCR_LANGUAGE_SET.has(code);
}

/** The language to load when the text is not usable yet. An unknown script is not English. */
export function ocrBootstrap(script: string | undefined): string | null {
  const code = script ? SCRIPT_BOOTSTRAP[script] : undefined;
  return hosted(code) ? code : null;
}

/**
 * A failed detection or an unknown script is not English.
 * A detected script still uses the text when the text can name a hosted language.
 */
export function languageAfterDetection(input: {
  detected: boolean;
  script?: string | undefined;
  text: string;
}): { language: string | null; script: string | null; undetected: boolean } {
  const script = input.script?.trim() ?? '';
  if (!input.detected || script === '' || ocrBootstrap(script) === null) {
    return { language: null, script: null, undetected: true };
  }
  return {
    language: chooseOcrLanguage({ script, text: input.text }),
    script,
    undetected: false,
  };
}

/**
 * Picks one hosted language. Usable text wins over the script. The script is only the
 * first pass. `osd` is not a language.
 */
export function chooseOcrLanguage(input: { script?: string | undefined; text: string }): string {
  if (textLayerUsable(input.text)) {
    const guessed = franc(input.text);
    const code = FRANC_TO_TESS[guessed] ?? guessed;
    if (hosted(code)) return code;
  }
  return ocrBootstrap(input.script) ?? 'eng';
}

/** Builds the facts the store keeps. Confidence is clamped and does not set `low`. */
export function ocrFacts(
  confidence: number,
  pages: readonly OcrPageFact[],
  corrected: boolean,
  recognition?: { language: string | null; script: string | null; undetected?: boolean },
): OcrFacts {
  const undetected = recognition?.undetected === true;
  return {
    derived: true,
    source: 'user',
    confidence: clampOcrConfidence(confidence),
    corrected,
    low: undetected,
    language: recognition?.language ?? null,
    script: recognition?.script ?? null,
    ...(undetected ? { detected: false as const } : {}),
    pages: pages.map((page) => ({
      page: page.page,
      confidence: clampOcrConfidence(page.confidence),
      ...(page.script !== undefined ? { script: page.script } : {}),
      ...(page.language !== undefined ? { language: page.language } : {}),
    })),
  };
}
