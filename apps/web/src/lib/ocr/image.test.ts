import { describe, expect, it } from 'vitest';
import {
  adaptiveBinarize,
  contrastStretch,
  cropGray,
  denoise,
  estimateSkew,
  grayscale,
  luminanceStd,
  medianInkHeight,
  normalizeDpi,
  rotate,
  scaleImage,
  speckRatio,
} from './image';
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

function lineAt(angleDeg: number): Gray {
  const width = 180;
  const height = 90;
  const data = new Uint8Array(width * height);
  data.fill(255);
  const rad = (angleDeg * Math.PI) / 180;
  const cx = width / 2;
  const cy = height / 2;
  for (let x = 24; x < 156; x += 1) {
    const y = Math.round(cy + (x - cx) * Math.tan(rad));
    for (let t = -1; t <= 1; t += 1) {
      const yy = y + t;
      if (yy >= 0 && yy < height) data[yy * width + x] = 0;
    }
  }
  return { width, height, data };
}

describe('grayscale', () => {
  it('uses the Rec. 601 weights', () => {
    expect(grayscale([255, 0, 0, 255], 1, 1).data[0]).toBe(76);
    expect(grayscale([0, 255, 0, 255], 1, 1).data[0]).toBe(150);
    expect(grayscale([0, 0, 255, 255], 1, 1).data[0]).toBe(29);
    expect(grayscale([255, 255, 255, 255], 1, 1).data[0]).toBe(255);
    expect(grayscale([0, 0, 0, 255], 1, 1).data[0]).toBe(0);
  });
});

describe('contrast stretch', () => {
  it('maps the low and high samples to the ends of the range', () => {
    const src = gray(2, 2, (x) => (x === 0 ? 100 : 180));
    const out = contrastStretch(src);
    expect(out.data[0]).toBe(0);
    expect(out.data[1]).toBe(255);
  });

  it('leaves a full black and white range untouched', () => {
    const src = gray(2, 2, (x) => (x === 0 ? 0 : 255));
    expect(contrastStretch(src)).toBe(src);
  });

  it('leaves a flat image unchanged', () => {
    const src = gray(4, 4, 128);
    expect(contrastStretch(src).data[0]).toBe(128);
    expect(luminanceStd(src)).toBe(0);
  });
});

describe('adaptive binarization', () => {
  it('keeps a dark block black and a white corner white', () => {
    const src = gray(31, 31, (x, y) => (x >= 13 && x < 18 && y >= 13 && y < 18 ? 0 : 255));
    const out = adaptiveBinarize(src);
    expect(out.data[15 * 31 + 15]).toBe(0);
    expect(out.data[0]).toBe(255);
  });

  it('uses the full standard-deviation range', () => {
    const data = new Uint8Array(81);
    for (let i = 0; i < data.length; i += 1) data[i] = i % 3 === 0 ? 40 : 200;
    const out = adaptiveBinarize({ width: 9, height: 9, data }, 5, 0.34);
    expect(out.data[2]).toBe(255);
  });

  it('treats a uniform grey field as background', () => {
    const out = adaptiveBinarize(gray(16, 16, 200));
    expect(out.data.every((value) => value === 255)).toBe(true);
  });
});

describe('denoise', () => {
  it('removes an isolated speck and keeps a solid block', () => {
    const src = gray(11, 11, (x, y) => {
      if (x === 1 && y === 1) return 0;
      if (x >= 4 && x <= 8 && y >= 4 && y <= 8) return 0;
      return 255;
    });
    expect(speckRatio(src)).toBeGreaterThan(0);
    const out = denoise(src);
    expect(out.data[1 * 11 + 1]).toBe(255);
    expect(out.data[6 * 11 + 6]).toBe(0);
  });
});

describe('ink threshold', () => {
  it('does not treat grey 150 as ink', () => {
    const src = gray(12, 12, (x, y) => (x >= 2 && x < 8 && y >= 2 && y < 8 ? 150 : 255));
    expect(medianInkHeight(src)).toBe(0);
  });
});

describe('deskew', () => {
  it('reads both tilt signs out to the edge of the search', () => {
    for (const angle of [7, -7, 5, -5]) {
      const skew = estimateSkew(lineAt(angle));
      expect(Math.sign(skew)).toBe(Math.sign(angle));
      expect(Math.abs(skew - angle)).toBeLessThanOrEqual(1);
      const levelled = rotate(lineAt(angle), -skew);
      expect(levelled.width).toBeGreaterThan(lineAt(angle).width);
      expect(levelled.height).toBeGreaterThan(lineAt(angle).height);
      expect(Math.abs(estimateSkew(levelled))).toBeLessThanOrEqual(1);
    }
  });

  it('reads an upright line as zero and a five degree line as about five', () => {
    expect(Math.abs(estimateSkew(lineAt(0)))).toBeLessThanOrEqual(0.5);
    const skew = estimateSkew(lineAt(5));
    expect(Math.abs(skew - 5)).toBeLessThanOrEqual(1);
    expect(Math.abs(estimateSkew(rotate(lineAt(5), -skew)))).toBeLessThanOrEqual(1);
  });

  it('fills the new corners with the page colour', () => {
    const grayPage = rotate(
      gray(40, 24, (x, y) => (x > 10 && x < 30 && y > 6 && y < 18 ? 0 : 180)),
      20,
    );
    expect(grayPage.width).toBeGreaterThan(40);
    expect(grayPage.data[0]).toBe(180);
    expect(grayPage.data[grayPage.data.length - 1]).toBe(180);
    const whitePage = rotate(gray(30, 16, 255), 15);
    expect(whitePage.data[0]).toBe(255);
  });

  it('leaves a zero-degree rotation pixel-identical', () => {
    const src = lineAt(0);
    const out = rotate(src, 0);
    expect(out.width).toBe(src.width);
    expect(out.data[0]).toBe(src.data[0]);
  });
});

describe('scale and DPI', () => {
  it('repeats each pixel in a 2x nearest scale', () => {
    const src: Gray = { width: 2, height: 2, data: Uint8Array.of(10, 20, 30, 40) };
    const out = scaleImage(src, 2);
    expect(out.width).toBe(4);
    expect(out.height).toBe(4);
    expect(out.data[0]).toBe(10);
    expect(out.data[3]).toBe(20);
    expect(out.data[15]).toBe(40);
  });

  it('scales toward 300 DPI and stops at the long-edge cap', () => {
    const src = gray(20, 10, 255);
    expect(normalizeDpi(src, 300).width).toBe(20);
    const capped = normalizeDpi(src, 100, 300, 40);
    expect(capped.width).toBe(40);
    expect(capped.height).toBe(20);
  });

  it('crops with padding and stays inside the image', () => {
    const src = gray(10, 8, (x, y) => x + y);
    const out = cropGray(src, { x0: 2, y0: 1, x1: 5, y1: 4 }, 1);
    expect(out.width).toBe(5);
    expect(out.height).toBe(5);
    expect(out.data[0]).toBe(src.data[0 * 10 + 1]);
  });
});

describe('ink height', () => {
  it('is the block height, and zero when the page is blank', () => {
    const block = gray(12, 12, (x, y) => (x >= 2 && x < 7 && y >= 3 && y < 8 ? 0 : 255));
    expect(medianInkHeight(block)).toBe(5);
    expect(medianInkHeight(gray(8, 8, 255))).toBe(0);
  });
});
