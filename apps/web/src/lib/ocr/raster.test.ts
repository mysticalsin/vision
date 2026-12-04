import { afterEach, describe, expect, it, vi } from 'vitest';
import { assertImagePixels, decodeRgba, declaredImageSize } from './raster';

function pngHeader(width: number, height: number): ArrayBuffer {
  const bytes = new Uint8Array(24);
  bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0);
  const view = new DataView(bytes.buffer);
  view.setUint32(8, 13);
  bytes.set([0x49, 0x48, 0x44, 0x52], 12);
  view.setUint32(16, width);
  view.setUint32(20, height);
  return bytes.buffer;
}

describe('decode limits', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('refuses a declared 30000 by 30000 header without decoding', async () => {
    let decoded = 0;
    vi.stubGlobal('createImageBitmap', () => {
      decoded += 1;
      throw new Error('allocated');
    });
    const blob = new Blob([pngHeader(30_000, 30_000)], { type: 'image/png' });
    await expect(decodeRgba(blob)).rejects.toThrow('That file is too large');
    expect(decoded).toBe(0);
  });

  it('allows exactly 40 megapixels and refuses a WebP without decoding', async () => {
    assertImagePixels(5_000, 8_000);
    expect(() => assertImagePixels(5_001, 8_000)).toThrow('That file is too large');
    let decoded = 0;
    vi.stubGlobal('createImageBitmap', () => {
      decoded += 1;
      throw new Error('allocated');
    });
    const webp = new Uint8Array([0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x45, 0x42, 0x50]);
    const copy = new Uint8Array(webp.byteLength);
    copy.set(webp);
    await expect(decodeRgba(new Blob([copy.buffer], { type: 'image/png' }))).rejects.toThrow(
      "This image type isn't supported",
    );
    expect(decoded).toBe(0);
  });

  it('allows the exact cap and each exact side, and refuses one pixel past either', async () => {
    assertImagePixels(5_000, 8_000);
    assertImagePixels(1_000_000, 1);
    assertImagePixels(1, 1_000_000);
    expect(() => assertImagePixels(5_000, 8_000 + 1 / 5_000)).toThrow('That file is too large');
    expect(() => assertImagePixels(1_000_001, 1)).toThrow('That file is too large');
    expect(() => assertImagePixels(1, 1_000_001)).toThrow('That file is too large');
    let decoded = 0;
    vi.stubGlobal('createImageBitmap', () => {
      decoded += 1;
      throw new Error('allocated');
    });
    await expect(
      decodeRgba(new Blob([pngHeader(1_000_001, 1)], { type: 'image/png' })),
    ).rejects.toThrow('That file is too large');
    await expect(
      decodeRgba(new Blob([pngHeader(1, 1_000_001)], { type: 'image/png' })),
    ).rejects.toThrow('That file is too large');
    await expect(
      decodeRgba(new Blob([pngHeader(5_001, 8_000)], { type: 'image/png' })),
    ).rejects.toThrow('That file is too large');
    expect(decoded).toBe(0);
    await expect(
      decodeRgba(new Blob([pngHeader(5_000, 8_000)], { type: 'image/png' })),
    ).rejects.toThrow('allocated');
    await expect(
      decodeRgba(new Blob([pngHeader(1_000_000, 1)], { type: 'image/png' })),
    ).rejects.toThrow('allocated');
    expect(decoded).toBe(2);
  });

  it('refuses a decoded bitmap that is over the cap after a small header', async () => {
    let reads = 0;
    vi.stubGlobal('createImageBitmap', async () => ({
      width: 1_000_001,
      height: 1,
      close() {
        return undefined;
      },
    }));
    vi.stubGlobal(
      'OffscreenCanvas',
      class {
        getContext() {
          return {
            drawImage() {
              return undefined;
            },
            getImageData() {
              reads += 1;
              return { data: new Uint8ClampedArray(4) };
            },
            putImageData() {
              return undefined;
            },
          };
        }
      },
    );
    await expect(decodeRgba(new Blob([pngHeader(8, 8)], { type: 'image/png' }))).rejects.toThrow(
      'That file is too large',
    );
    expect(reads).toBe(0);
  });

  it('swaps JPEG dimensions when EXIF orientation is 5, 6, 7, or 8', () => {
    for (const orientation of [5, 6, 7, 8]) {
      expect(declaredImageSize(jpeg(30, 10, orientation))).toEqual({ width: 10, height: 30 });
    }
    for (const orientation of [1, 2, 3, 4]) {
      expect(declaredImageSize(jpeg(30, 10, orientation))).toEqual({ width: 30, height: 10 });
    }
    expect(declaredImageSize(jpeg(30, 10, null))).toEqual({ width: 30, height: 10 });
  });
});

function jpeg(width: number, height: number, orientation: number | null): Uint8Array {
  const exif = orientation === null ? new Uint8Array() : exifSegment(orientation);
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
  const out = new Uint8Array(2 + exif.length + sof.length + 2);
  out[0] = 0xff;
  out[1] = 0xd8;
  out.set(exif, 2);
  out.set(sof, 2 + exif.length);
  out[out.length - 2] = 0xff;
  out[out.length - 1] = 0xd9;
  return out;
}

function exifSegment(orientation: number): Uint8Array {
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
  return app;
}
