import { describe, expect, it } from 'vitest';
import { LAYOUT_LABELS, blankMasks, layoutRegions, readingRegions, type LayoutRegion } from './layout.js';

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

describe('borderless table', () => {
  it('keeps a table the model scored under the official 0.5 cutoff', () => {
    const table = LAYOUT_LABELS.indexOf('table');
    const text = LAYOUT_LABELS.indexOf('text');
    const rows = Float32Array.of(
      text,
      0.5,
      100,
      40,
      260,
      70,
      0,
      table,
      0.36,
      100,
      80,
      580,
      180,
      1,
      text,
      0.36,
      100,
      90,
      400,
      120,
      2,
      table,
      0.2,
      10,
      10,
      40,
      40,
      3,
    );
    const regions = layoutRegions(rows, 800, 800);
    expect(regions.map((region) => region.label)).toEqual(['text', 'table']);
    expect(regions[1]?.prompt).toBe('Table Recognition:');
    expect(regions[1]?.score).toBeCloseTo(0.36);
  });
});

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
