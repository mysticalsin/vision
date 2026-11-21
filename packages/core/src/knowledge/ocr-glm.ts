/**
 * The in-browser reader as a parser, and the flag that keeps Tesseract in front
 * until a benchmark shows GLM ahead on both error rates.
 */
import { toMarkdown } from './blocks.js';
import { LOW_OCR_CONFIDENCE } from './ocr.js';
import { guardOcrPages } from './ocr-guards.js';
import {
  PARSED_SCHEMA_VERSION,
  type ParsedDocument,
  type ParsedPage,
  type ParseWarningCode,
} from './parsed.js';
import {
  createParserRegistry,
  type FormatParser,
  type ParseContext,
  type ParserLimits,
  type ParserRegistry,
  type SupportedMediaType,
} from './registry.js';

/** onnx-community/GLM-OCR-ONNX, the q4f16 revision. */
export const GLM_OCR_REVISION = 'aea46198f09e3aa2b63422dd234f1cc66afffe52';

/** PaddlePaddle/PP-DocLayoutV3_onnx. */
export const LAYOUT_REVISION = '46bbdf188bb0a772c08aed74882ce7e51a8f1ea6';

/** The transformers.js release this reader is written against. */
export const TRANSFORMERS_VERSION = '4.3.2';

export const TESSERACT_VERSION = '7.0.0';

/**
 * Stays on Tesseract. Flip this only after {@link glmBeatsTesseract} is true for
 * a headed run. The default call does not pass a passing report, so the reader
 * stays on Tesseract either way.
 */
export const OCR_ENGINE_FLAG: 'tesseract' | 'glm' = 'tesseract';

export interface OcrEngineScores {
  cer: number;
  wer: number;
}

export interface OcrBenchmarkScores {
  glm: OcrEngineScores;
  tesseract: OcrEngineScores;
}

export interface OcrReadPage {
  text: string;
  tokens: readonly string[];
  /** Null when the model did not return a 0–100 score. That page is low. */
  confidence: number | null;
}

export interface OcrReader {
  (bytes: Uint8Array, ctx: ParseContext): Promise<{ pages: OcrReadPage[] }>;
}

const OCR_LIMITS: ParserLimits = {
  maxBytes: 25 * 1024 * 1024,
  maxBlocks: 5_000,
  maxCharsPerPage: 1_000_000,
  maxPages: 200,
};

/** True only when GLM is strictly ahead on both rates. A tie stays with Tesseract. */
export function glmBeatsTesseract(scores: OcrBenchmarkScores): boolean {
  return scores.glm.cer < scores.tesseract.cer && scores.glm.wer < scores.tesseract.wer;
}

/**
 * GLM only when the flag asks for it, the browser can run it, and the benchmark
 * says it is ahead. Anything else is Tesseract.
 */
export function selectOcrEngine(input: {
  webgpu: boolean;
  benchmark?: OcrBenchmarkScores | null;
  flag?: 'tesseract' | 'glm';
}): 'glm' | 'tesseract' {
  const flag = input.flag ?? OCR_ENGINE_FLAG;
  if (flag !== 'glm' || !input.webgpu) return 'tesseract';
  if (!input.benchmark || !glmBeatsTesseract(input.benchmark)) return 'tesseract';
  return 'glm';
}

function pageText(original: string, tokens: readonly string[], stopped: boolean): string {
  if (!stopped) return original;
  return tokens.join(' ');
}

/** Builds the document the store can keep. Guards and the 80 cutoff run here. */
export function toOcrDocument(input: {
  id: 'ocr-glm' | 'ocr-tesseract';
  version: string;
  engine: { name: string; revision: string };
  mediaType: SupportedMediaType;
  sha256: string;
  bytes: number;
  pages: readonly OcrReadPage[];
}): ParsedDocument {
  const numbered = input.pages.map((page, index) => ({
    page: index + 1,
    tokens: page.tokens,
  }));
  const guarded = guardOcrPages(numbered);
  const warnings: { code: ParseWarningCode; page?: number }[] = [];
  const pages: ParsedPage[] = [];
  const blocks: ParsedDocument['blocks'] = [];
  for (let index = 0; index < input.pages.length; index += 1) {
    const source = input.pages[index];
    const kept = guarded.pages[index];
    if (!source || !kept) continue;
    const text = pageText(source.text, kept.tokens, kept.stopped);
    const confidence = source.confidence === null ? 0 : source.confidence;
    const low = confidence < LOW_OCR_CONFIDENCE;
    const page = index + 1;
    if (kept.stopped) warnings.push({ code: 'repetition_stopped', page });
    if (low) warnings.push({ code: 'low_confidence', page });
    pages.push({
      n: page,
      source: 'ocr',
      blank: text.trim() === '',
      confidence,
      low,
      corrected: false,
    });
    blocks.push({
      id: `p${page}-b1`,
      page,
      kind: 'text',
      text,
      confidence,
    });
  }
  const document = {
    schema: PARSED_SCHEMA_VERSION,
    parser: { id: input.id, version: input.version, engine: input.engine },
    mediaType: input.mediaType,
    sha256: input.sha256,
    bytes: input.bytes,
    pages,
    blocks,
    images: [],
    warnings,
  };
  return { ...document, markdown: toMarkdown(document) };
}

function readerParser(
  id: 'ocr-glm' | 'ocr-tesseract',
  version: string,
  engine: { name: string; revision: string },
  read: OcrReader,
): FormatParser {
  return {
    id,
    version,
    accepts: ['image/png', 'image/jpeg'],
    runtime: 'browser',
    limits: OCR_LIMITS,
    async parse(bytes, ctx) {
      if (ctx.signal.aborted) {
        throw new Error('cancelled');
      }
      const readPages = await read(bytes, ctx);
      const mediaType = bytes[0] === 0xff && bytes[1] === 0xd8 ? 'image/jpeg' : 'image/png';
      return toOcrDocument({
        id,
        version,
        engine,
        mediaType,
        sha256: ctx.sha256,
        bytes: bytes.byteLength,
        pages: readPages.pages,
      });
    },
  };
}

/** Browser parser for GLM-OCR. The read function is injected so tests do not load a model. */
export function createOcrGlmParser(read: OcrReader): FormatParser {
  return readerParser(
    'ocr-glm',
    TRANSFORMERS_VERSION,
    { name: 'glm-ocr', revision: GLM_OCR_REVISION },
    read,
  );
}

export function createOcrTesseractParser(read: OcrReader): FormatParser {
  return readerParser(
    'ocr-tesseract',
    TESSERACT_VERSION,
    { name: 'tesseract', revision: TESSERACT_VERSION },
    read,
  );
}

/** One browser parser for images. The choice decides which one is registered. */
export function createBrowserOcrRegistry(
  choice: 'glm' | 'tesseract',
  readers: { glm: OcrReader; tesseract: OcrReader },
): ParserRegistry {
  const parser =
    choice === 'glm'
      ? createOcrGlmParser(readers.glm)
      : createOcrTesseractParser(readers.tesseract);
  return createParserRegistry([parser]);
}
