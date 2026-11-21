import { describe, expect, it } from 'vitest';
import { MAX_RASTER_PIXELS, guardRasterBytes, renderedPagePixels } from './image-guard.js';

function png(width: number, height: number): Uint8Array {
  const bytes = new Uint8Array(24);
  bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0);
  const view = new DataView(bytes.buffer);
  view.setUint32(8, 13);
  bytes.set([0x49, 0x48, 0x44, 0x52], 12);
  view.setUint32(16, width);
  view.setUint32(20, height);
  return bytes;
}

describe('raster guard', () => {
  it('allows exactly 40 megapixels and refuses one pixel more', () => {
    expect(guardRasterBytes(png(5_000, 8_000))).toEqual({ ok: true, width: 5_000, height: 8_000 });
    expect(MAX_RASTER_PIXELS).toBe(40_000_000);
    expect(guardRasterBytes(png(5_001, 8_000))).toEqual({ ok: false, reason: 'too-large' });
  });

  it('refuses a declared 30000 by 30000 header, an empty blob, and a type that is not a raster', () => {
    expect(guardRasterBytes(png(30_000, 30_000))).toEqual({ ok: false, reason: 'too-large' });
    expect(guardRasterBytes(new Uint8Array())).toEqual({ ok: false, reason: 'unsupported' });
    expect(guardRasterBytes(Uint8Array.from([0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x45, 0x42, 0x50]))).toEqual({
      ok: false,
      reason: 'unsupported',
    });
    expect(guardRasterBytes(Uint8Array.from([0xff, 0xd8, 0xff, 0xd9]))).toEqual({
      ok: false,
      reason: 'unsupported',
    });
  });

  it('flags a PDF page whose raster would pass 40 megapixels', () => {
    expect(renderedPagePixels(612, 792, 1400)).toBeLessThan(MAX_RASTER_PIXELS);
    expect(renderedPagePixels(100, 10_000, 1400)).toBeGreaterThan(MAX_RASTER_PIXELS);
  });
});
