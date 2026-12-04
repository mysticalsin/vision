/**
 * The document shape a parser returns. The stored text for today's formats stays the
 * extractor string. `toMarkdown` is a separate renderer: it escapes HTML and markdown.
 */
import type { SupportedMediaType } from './registry.js';

export const PARSED_SCHEMA_VERSION = 1 as const;

export type ParserId =
  'text' | 'pdf-layer' | 'docx' | 'xlsx' | 'pptx' | 'ocr-glm' | 'ocr-tesseract';

export type BlockKind =
  | 'title'
  | 'text'
  | 'list'
  | 'table'
  | 'figure'
  | 'caption'
  | 'footnote'
  | 'equation'
  | 'header'
  | 'footer'
  | 'page_number'
  | 'aside'
  | 'code';

/** Page-relative integers, each clamped to 0..1000. */
export type BBox = readonly [x1: number, y1: number, x2: number, y2: number];

export interface TableCell {
  text: string;
  header: boolean;
  /** 1..50. */
  colspan: number;
  /** 1..50. */
  rowspan: number;
}

export interface Block {
  /** `p{page}-b{index}`. */
  id: string;
  /** 1-based. A blank page still takes a number. */
  page: number;
  kind: BlockKind;
  level?: 1 | 2 | 3 | 4 | 5 | 6;
  bbox?: BBox;
  /** Plain text. Not HTML. */
  text: string;
  cells?: TableCell[][];
  /** Id of the block this one continues. */
  continues?: string;
  /** 0..100. */
  confidence?: number;
}

export interface ParsedPage {
  n: number;
  source: 'layer' | 'ocr' | 'native';
  blank: boolean;
  confidence?: number;
  low: boolean;
  corrected: boolean;
}

export interface ParsedImage {
  id: string;
  page: number;
  bbox?: BBox;
  caption?: string;
  r2Key?: string;
}

export type ParseWarningCode =
  'pages_truncated' | 'output_capped' | 'repetition_stopped' | 'low_confidence' | 'image_skipped';

export interface ParsedDocument {
  schema: typeof PARSED_SCHEMA_VERSION;
  parser: {
    id: ParserId;
    version: string;
    engine?: { name: string; revision: string };
  };
  mediaType: SupportedMediaType;
  sha256: string;
  bytes: number;
  language?: string;
  script?: string;
  pages: ParsedPage[];
  blocks: Block[];
  images: ParsedImage[];
  /** The text that is stored. Today's parsers set this from the extractor, not from `toMarkdown`. */
  markdown: string;
  warnings: { code: ParseWarningCode; page?: number }[];
}

function clampUnit(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.min(1000, Math.max(0, Math.round(value)));
}

/** Rounds to the nearest integer, then clamps each corner into 0..1000. */
export function clampBBox(box: readonly [number, number, number, number]): BBox {
  return [clampUnit(box[0]), clampUnit(box[1]), clampUnit(box[2]), clampUnit(box[3])];
}

/** Rounds to the nearest integer, then clamps into 1..50. */
export function clampSpan(value: number): number {
  if (!Number.isFinite(value)) return 1;
  return Math.min(50, Math.max(1, Math.round(value)));
}
