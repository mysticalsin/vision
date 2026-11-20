/**
 * Facts about text that came from OCR. The store records them next to the item.
 * Nothing here calls a model: a confidence is a number the engine already returned.
 */

import { franc } from 'franc';
import { glmPageLow } from './ocr-quality.js';
import { OCR_LANGUAGE_SET } from './ocr-languages.js';

export { OCR_LANGUAGES } from './ocr-languages.js';

/** A page under this, out of 100, is flagged. One setting for the store and the page. */
export const LOW_OCR_CONFIDENCE = 80;

/** A text layer shorter than this is treated as a scan. */
const MIN_TEXT_LAYER_CHARS = 20;

export const OCR_ENGINES = ['tesseract', 'glm'] as const;
export type OcrEngineId = (typeof OCR_ENGINES)[number];

export interface OcrPageFact {
  page: number;
  /** Tesseract's 0–100 score. Absent for GLM, which does not return one. */
  confidence?: number;
  engine?: OcrEngineId;
  /** Tesseract script name, when this page was recognised. */
  script?: string | null;
  /** Hosted language code, when this page was recognised. Null means it was not detected. */
  language?: string | null;
  /** GLM only. Count of repeat loops in the page text. */
  repeatLoops?: number;
  /** GLM only. True when the invented-text detector fired. */
  invented?: boolean;
  /**
   * GLM only. Mean selected-token log-prob, or null when the runtime does not expose it.
   * No cutoff is applied.
   */
  meanLogprob?: number | null;
}

export interface OcrFacts {
  derived: true;
  /** Null when every page was read by GLM and no confidence exists. */
  confidence: number | null;
  corrected: boolean;
  /** True when the item or any page is under {@link LOW_OCR_CONFIDENCE}, or the language was not detected. */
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

/** Tesseract uses 80. GLM uses the repeat-loop and invented-text signals, not a made-up score. */
export function pageNeedsReview(page: OcrPageFact): boolean {
  if (page.engine === 'glm') {
    return glmPageLow({
      repeatLoops: page.repeatLoops ?? 0,
      invented: page.invented === true,
      meanLogprob: page.meanLogprob ?? null,
    });
  }
  return (page.confidence ?? 0) < LOW_OCR_CONFIDENCE;
}

/** Builds the facts the store keeps. `low` is computed here and is not taken from the caller. */
export function ocrFacts(
  confidence: number | null,
  pages: readonly OcrPageFact[],
  corrected: boolean,
  recognition?: { language: string | null; script: string | null; undetected?: boolean },
): OcrFacts {
  const undetected = recognition?.undetected === true;
  const low =
    undetected ||
    (confidence !== null && confidence < LOW_OCR_CONFIDENCE) ||
    pages.some((page) => pageNeedsReview(page));
  return {
    derived: true,
    confidence,
    corrected,
    low,
    language: recognition?.language ?? null,
    script: recognition?.script ?? null,
    ...(undetected ? { detected: false as const } : {}),
    pages: pages.map((page) => ({
      page: page.page,
      ...(page.confidence !== undefined ? { confidence: page.confidence } : {}),
      ...(page.engine !== undefined ? { engine: page.engine } : {}),
      ...(page.script !== undefined ? { script: page.script } : {}),
      ...(page.language !== undefined ? { language: page.language } : {}),
      ...(page.repeatLoops !== undefined ? { repeatLoops: page.repeatLoops } : {}),
      ...(page.invented !== undefined ? { invented: page.invented } : {}),
      ...(page.meanLogprob !== undefined ? { meanLogprob: page.meanLogprob } : {}),
    })),
  };
}
