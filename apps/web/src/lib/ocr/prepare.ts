/**
 * Chooses which image steps a page needs.
 * A clean page is left alone, so the recogniser sees the same pixels as before.
 * Full-page 300 DPI raster (what Unlimited-OCR asks of a PDF renderer) is not
 * applied to a page that is already wide. Small ink is scaled instead, and a
 * short page can still be normalised toward 300 DPI.
 * Sauvola binarization and contrast stretch are implemented and not selected.
 */

import {
  denoise,
  estimateSkew,
  medianInkHeight,
  normalizeDpi,
  rotate,
  scaleImage,
  speckRatio,
} from './image';
import { DECODE_LONG_EDGE, ImageTooLargeError } from './raster';
import type { Gray, PrepareResult } from './types';

const SPECK = 0.004;
const SKEW_MIN = 1.5;
const SMALL_INK = 14;
const DPI_INK_MAX = 20;
const MAX_EDGE = 2000;

let peakBytes = 0;

export function resetPipelineBytes(): void {
  peakBytes = 0;
}

export function notePipelineBytes(bytes: number): void {
  if (bytes > peakBytes) peakBytes = bytes;
}

/** Largest gray buffer this page allocated. Not the browser heap. */
export function pipelineBytes(): number {
  return peakBytes;
}

function keep(image: Gray): Gray {
  notePipelineBytes(image.data.byteLength);
  return image;
}

export function prepareGray(src: Gray, options?: { sourceDpi?: number }): PrepareResult {
  if (src.width * src.height > DECODE_LONG_EDGE * DECODE_LONG_EDGE) throw new ImageTooLargeError();
  resetPipelineBytes();
  const steps: string[] = [];
  let image = keep(src);
  if (speckRatio(image) > SPECK) {
    image = keep(denoise(image));
    steps.push('denoise');
  }
  // Contrast stretch is implemented and not selected. On these pages Tesseract
  // already read the low-contrast type, and stretching did not lower the error.
  const skew = estimateSkew(image);
  if (Math.abs(skew) >= SKEW_MIN) {
    image = keep(rotate(image, -skew));
    steps.push('deskew');
  }
  let ink = medianInkHeight(image);
  for (let guard = 0; ink > 0 && ink < SMALL_INK && guard < 2; guard += 1) {
    if (Math.max(image.width, image.height) * 2 > MAX_EDGE) break;
    image = keep(scaleImage(image, 2));
    steps.push('upscale');
    ink = medianInkHeight(image);
  }
  const sourceDpi = options?.sourceDpi;
  if (
    sourceDpi !== undefined &&
    ink >= SMALL_INK &&
    ink < DPI_INK_MAX &&
    Math.max(image.width, image.height) < 1600
  ) {
    const scaled = normalizeDpi(image, sourceDpi, 300, MAX_EDGE);
    if (scaled !== image) {
      image = keep(scaled);
      steps.push('dpi');
    }
  }
  return { image, steps, skewDegrees: skew, passthrough: steps.length === 0 };
}
