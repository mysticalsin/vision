/** One-channel image, row-major, 0 black to 255 white. */
export interface Gray {
  readonly width: number;
  readonly height: number;
  readonly data: Uint8Array;
}

export interface PlacedWord {
  readonly text: string;
  readonly x0: number;
  readonly y0: number;
  readonly x1: number;
  readonly y1: number;
  readonly confidence: number;
}

export interface LineBox {
  readonly text: string;
  readonly confidence: number;
  readonly x0: number;
  readonly y0: number;
  readonly x1: number;
  readonly y1: number;
}

export interface LayoutRegion {
  readonly kind: 'header' | 'footer' | 'text' | 'table';
  /** x0, y0, x1, y1 on a 0..1000 page, the same box the parser blocks use. */
  readonly box: readonly [number, number, number, number];
}

export interface LayoutPage {
  readonly text: string;
  readonly columns: number;
  readonly table: boolean;
  readonly dehyphenated: boolean;
  readonly regions: readonly LayoutRegion[];
  /** More words than a page is allowed to reorder. The caller keeps the raw text. */
  readonly capped?: true;
}

export interface PrepareResult {
  readonly image: Gray;
  readonly steps: readonly string[];
  readonly skewDegrees: number;
  readonly passthrough: boolean;
}

export interface PageText {
  readonly text: string;
  readonly table: boolean;
}
