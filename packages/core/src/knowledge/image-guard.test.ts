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

function jpeg(width: number, height: number, orientation: number): Uint8Array {
  const tiff = new Uint8Array([
    0x49,
    0x49,
    0x2a,
    0x00,
    0x08,
    0x00,
    0x00,
    0x00,
    0x01,
    0x00,
    0x12,
    0x01,
    0x03,
    0x00,
    0x01,
    0x00,
    0x00,
    0x00,
    orientation & 0xff,
    0x00,
    0x00,
    0x00,
    0x00,
    0x00,
    0x00,
    0x00,
  ]);
  const payload = 6 + tiff.length;
  const length = payload + 2;
  const app = new Uint8Array(4 + payload);
  app[0] = 0xff;
  app[1] = 0xe1;
  app[2] = (length >> 8) & 0xff;
  app[3] = length & 0xff;
  app.set([0x45, 0x78, 0x69, 0x66, 0x00, 0x00], 4);
  app.set(tiff, 10);
  const sof = new Uint8Array([
    0xff,
    0xc0,
    0x00,
    0x0b,
    0x08,
    (height >> 8) & 0xff,
    height & 0xff,
    (width >> 8) & 0xff,
    width & 0xff,
    0x01,
    0x01,
    0x11,
    0x00,
  ]);
  const out = new Uint8Array(2 + app.length + sof.length + 2);
  out[0] = 0xff;
  out[1] = 0xd8;
  out.set(app, 2);
  out.set(sof, 2 + app.length);
  out[out.length - 2] = 0xff;
  out[out.length - 1] = 0xd9;
  return out;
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
    expect(
      guardRasterBytes(
        Uint8Array.from([0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x45, 0x42, 0x50]),
      ),
    ).toEqual({
      ok: false,
      reason: 'unsupported',
    });
    expect(guardRasterBytes(Uint8Array.from([0xff, 0xd8, 0xff, 0xd9]))).toEqual({
      ok: false,
      reason: 'unsupported',
    });
  });

  it('allows a side of one million and refuses one pixel past it', () => {
    expect(guardRasterBytes(png(1_000_000, 1))).toEqual({ ok: true, width: 1_000_000, height: 1 });
    expect(guardRasterBytes(png(1, 1_000_000))).toEqual({ ok: true, width: 1, height: 1_000_000 });
    expect(guardRasterBytes(png(1_000_001, 1))).toEqual({ ok: false, reason: 'too-large' });
    expect(guardRasterBytes(png(1, 1_000_001))).toEqual({ ok: false, reason: 'too-large' });
  });

  it('swaps a JPEG whose EXIF orientation is 6', () => {
    expect(guardRasterBytes(jpeg(30, 10, 6))).toEqual({ ok: true, width: 10, height: 30 });
    expect(guardRasterBytes(jpeg(30, 10, 1))).toEqual({ ok: true, width: 30, height: 10 });
  });

  it('flags a PDF page whose raster would pass 40 megapixels', () => {
    expect(renderedPagePixels(612, 792, 1400)).toBeLessThan(MAX_RASTER_PIXELS);
    expect(renderedPagePixels(100, 10_000, 1400)).toBeGreaterThan(MAX_RASTER_PIXELS);
  });
});
