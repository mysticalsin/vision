import { describe, expect, it } from 'vitest';
import { estimateSkew } from './image';
import { prepareGray } from './prepare';
import type { Gray } from './types';

function gray(
  width: number,
  height: number,
  fill: number | ((x: number, y: number) => number),
): Gray {
  const data = new Uint8Array(width * height);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      data[y * width + x] = typeof fill === 'number' ? fill : fill(x, y);
    }
  }
  return { width, height, data };
}

function skewedLine(angle = 5): Gray {
  const width = 180;
  const height = 90;
  return gray(width, height, (x, y) => {
    const cx = width / 2;
    const cy = height / 2;
    const expected = cy + (x - cx) * Math.tan((angle * Math.PI) / 180);
    return x >= 24 && x < 156 && Math.abs(y - expected) <= 1 ? 0 : 255;
  });
}

describe('prepareGray', () => {
  it('leaves a clean high-contrast page untouched', () => {
    const src = gray(40, 40, (x, y) => (x >= 8 && x < 28 && y >= 10 && y < 26 ? 0 : 255));
    const out = prepareGray(src);
    expect(out.passthrough).toBe(true);
    expect(out.steps).toEqual([]);
    expect(out.skewDegrees).toBe(0);
    expect(out.image.data).toBe(src.data);
  });

  it('does not stretch or binarize a low-contrast page', () => {
    const src = gray(20, 20, (x) => (x < 10 ? 150 : 170));
    const out = prepareGray(src);
    expect(out.passthrough).toBe(true);
    expect(out.steps).not.toContain('contrast');
    expect(out.steps).not.toContain('binarize');
  });

  it('denoises isolated specks', () => {
    const src = gray(40, 40, (x, y) => (x % 4 === 1 && y % 4 === 1 ? 0 : 255));
    const out = prepareGray(src);
    expect(out.steps).toContain('denoise');
    expect(out.steps).not.toContain('binarize');
  });

  it('deskews a page tilted by about five degrees', () => {
    const out = prepareGray(skewedLine());
    expect(out.steps).toContain('deskew');
    expect(out.passthrough).toBe(false);
    expect(out.image.width).toBeGreaterThan(180);
    expect(out.image.height).toBeGreaterThan(90);
    expect(Math.abs(estimateSkew(out.image))).toBeLessThanOrEqual(1.5);
    const other = prepareGray(skewedLine(-5));
    expect(other.skewDegrees).toBeLessThan(0);
    expect(Math.abs(other.skewDegrees + 5)).toBeLessThanOrEqual(1);
    expect(other.image.width).toBeGreaterThan(180);
    expect(other.image.height).toBeGreaterThan(90);
    expect(Math.abs(estimateSkew(other.image))).toBeLessThanOrEqual(1.5);
    expect(Math.abs(out.skewDegrees - 5)).toBeLessThanOrEqual(1);
  });

  it('keeps scaling 8 pt ink until it reaches 14 px, inside the pixel cap', () => {
    const src = gray(24, 16, (x, y) => (x >= 4 && x < 8 && y >= 4 && y < 7 ? 0 : 255));
    const out = prepareGray(src);
    expect(out.image.width * out.image.height).toBeLessThanOrEqual(4_000_000);
    let minY = out.image.height;
    let maxY = 0;
    for (let y = 0; y < out.image.height; y += 1) {
      for (let x = 0; x < out.image.width; x += 1) {
        if ((out.image.data[y * out.image.width + x] ?? 255) < 128) {
          if (y < minY) minY = y;
          if (y > maxY) maxY = y;
        }
      }
    }
    expect(maxY - minY + 1).toBeGreaterThanOrEqual(14);
  });

  it('upsamples a short stroke twice and stops once the stroke is tall enough', () => {
    const src = gray(8, 8, (x, y) => (x >= 2 && x < 6 && y >= 2 && y < 6 ? 0 : 255));
    const out = prepareGray(src);
    expect(out.steps.filter((step) => step === 'upscale')).toHaveLength(2);
    expect(out.image.width).toBe(32);
  });

  it('normalises a short page toward 300 DPI and does not binarize', () => {
    const src = gray(30, 30, (x, y) => (y >= 7 && y < 23 && x >= 4 && x < 26 ? 0 : 255));
    const out = prepareGray(src, { sourceDpi: 100 });
    expect(out.steps).toContain('dpi');
    expect(out.image.width).toBeGreaterThan(30);
    expect(out.steps).not.toContain('binarize');
  });

  it('does not invent ink on a blank page', () => {
    const out = prepareGray(gray(16, 16, 255));
    expect(out.passthrough).toBe(true);
    expect(out.steps).not.toContain('upscale');
  });
});
