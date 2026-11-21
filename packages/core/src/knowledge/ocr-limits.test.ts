/**
 * A page that is too wide or too heavy is refused before it is decoded.
 */
import { describe, expect, it } from 'vitest';
import {
  OCR_MAX_DIMENSION,
  OCR_MAX_PAGES,
  OCR_MAX_PIXELS,
  imageExceedsOcrLimits,
} from './ocr-limits';

function png(width: number, height: number): Uint8Array {
  const bytes = new Uint8Array(24);
  bytes.set([137, 80, 78, 71, 13, 10, 26, 10]);
  const view = new DataView(bytes.buffer);
  view.setUint32(8, 13);
  bytes.set([73, 72, 68, 82], 12);
  view.setUint32(16, width);
  view.setUint32(20, height);
  return bytes;
}

function jpeg(width: number, height: number): Uint8Array {
  const bytes = new Uint8Array([0xff, 0xd8, 0xff, 0xc0, 0x00, 0x11, 0x08, 0, 0, 0, 0]);
  const view = new DataView(bytes.buffer);
  view.setUint16(7, height);
  view.setUint16(9, width);
  return bytes;
}

describe('ocr page limits', () => {
  it('keeps the 4 megapixel, canvas-side and 200 page caps', () => {
    expect(OCR_MAX_PIXELS).toBe(4_000_000);
    expect(OCR_MAX_DIMENSION).toBe(4096);
    expect(OCR_MAX_PAGES).toBe(200);
    expect(imageExceedsOcrLimits(png(100, 100))).toBe(false);
    expect(imageExceedsOcrLimits(png(2000, 2000))).toBe(false);
    expect(imageExceedsOcrLimits(png(5000, 10))).toBe(true);
    expect(imageExceedsOcrLimits(png(3000, 2000))).toBe(true);
    expect(imageExceedsOcrLimits(jpeg(1, 5000))).toBe(true);
    expect(imageExceedsOcrLimits(Uint8Array.of(1, 2, 3, 4))).toBe(false);
  });
});
