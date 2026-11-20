import { describe, expect, it } from 'vitest';
import { blankMasks, readingRegions, type LayoutRegion } from './layout.js';

const text: LayoutRegion = {
  label: 'text',
  score: 0.76,
  x: 193,
  y: 130,
  width: 1437,
  height: 197,
  order: 0,
  prompt: 'Text Recognition:',
};

const seal: LayoutRegion = {
  label: 'seal',
  score: 0.7,
  x: 1005,
  y: 150,
  width: 626,
  height: 292,
  order: 1,
  prompt: 'Text Recognition:',
};

describe('seal overlap', () => {
  it('masks text inside a seal and keeps the seal box whole', () => {
    const reads = readingRegions([text, seal]);
    const sealRead = reads.find((region) => region.label === 'seal');
    expect(sealRead).toMatchObject({ x: 1005, y: 150, width: 626, height: 292, masks: [] });
    const textRead = reads.find((region) => region.label === 'text');
    expect(textRead?.masks).toEqual([{ x: 1005, y: 150, width: 625, height: 177 }]);
  });

  it('paints the mask white and leaves the pixels outside it', () => {
    const pixels = new Uint8Array(4 * 4 * 3);
    blankMasks(pixels, 4, 4, 3, [{ x: 2, y: 1, width: 2, height: 2 }]);
    expect(pixels[0]).toBe(0);
    expect(pixels[18]).toBe(255);
    expect(pixels[19]).toBe(255);
    expect(pixels[20]).toBe(255);
  });
});
