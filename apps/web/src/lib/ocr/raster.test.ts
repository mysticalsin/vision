import { afterEach, describe, expect, it, vi } from 'vitest';
import { decodeRgba } from './raster';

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
});
