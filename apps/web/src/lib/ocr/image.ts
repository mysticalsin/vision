/**
 * Page image steps that run before Tesseract.
 * Each step is original TypeScript. The ideas (grayscale, Sauvola binarization,
 * projection-profile deskew, speck denoise, small-text upscale, DPI scale)
 * are the CPU half of a document OCR pipeline. Baidu Unlimited-OCR is a GPU
 * model and is not called. Its MIT licence is recorded in ./NOTICE.
 */

import type { Gray } from './types';

const INK = 128;

export function grayscale(rgba: ArrayLike<number>, width: number, height: number): Gray {
  const data = new Uint8Array(width * height);
  for (let i = 0, p = 0; i < data.length; i += 1, p += 4) {
    const y = 0.299 * (rgba[p] ?? 0) + 0.587 * (rgba[p + 1] ?? 0) + 0.114 * (rgba[p + 2] ?? 0);
    data[i] = Math.round(y);
  }
  return { width, height, data };
}

export function luminanceStd(src: Gray): number {
  const n = src.data.length;
  if (n === 0) return 0;
  let sum = 0;
  for (let i = 0; i < n; i += 1) sum += src.data[i] ?? 0;
  const mean = sum / n;
  let square = 0;
  for (let i = 0; i < n; i += 1) {
    const d = (src.data[i] ?? 0) - mean;
    square += d * d;
  }
  return Math.sqrt(square / n);
}

function percentileFromHist(hist: Uint32Array, n: number, p: number): number {
  const target = Math.max(1, Math.ceil(p * n));
  let seen = 0;
  for (let value = 0; value < 256; value += 1) {
    seen += hist[value] ?? 0;
    if (seen >= target) return value;
  }
  return 255;
}

/** Stretch the 2nd and 98th percentile to 0 and 255. A flat image is unchanged. */
export function contrastStretch(src: Gray): Gray {
  const n = src.data.length;
  if (n === 0) return src;
  const hist = new Uint32Array(256);
  for (let i = 0; i < n; i += 1) hist[src.data[i] ?? 0] = (hist[src.data[i] ?? 0] ?? 0) + 1;
  const low = percentileFromHist(hist, n, 0.02);
  const high = percentileFromHist(hist, n, 0.98);
  // A wide range is already ink on paper. Stretching it only reallocates the page.
  if (high - low < 12 || high - low > 160) return src;
  const data = new Uint8Array(n);
  const span = high - low;
  for (let i = 0; i < n; i += 1) {
    const value = Math.round((((src.data[i] ?? 0) - low) * 255) / span);
    data[i] = value < 0 ? 0 : value > 255 ? 255 : value;
  }
  return { width: src.width, height: src.height, data };
}

function integralOf(
  src: Uint8Array,
  width: number,
  height: number,
  squares: boolean,
): Float64Array {
  const stride = width + 1;
  const ii = new Float64Array(stride * (height + 1));
  for (let y = 0; y < height; y += 1) {
    let row = 0;
    for (let x = 0; x < width; x += 1) {
      const value = src[y * width + x] ?? 0;
      row += squares ? value * value : value;
      ii[(y + 1) * stride + (x + 1)] = row + (ii[y * stride + (x + 1)] ?? 0);
    }
  }
  return ii;
}

function rectSum(
  ii: Float64Array,
  width: number,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
): number {
  const stride = width + 1;
  const a = ii[y0 * stride + x0] ?? 0;
  const b = ii[y0 * stride + (x1 + 1)] ?? 0;
  const c = ii[(y1 + 1) * stride + x0] ?? 0;
  const d = ii[(y1 + 1) * stride + (x1 + 1)] ?? 0;
  return d - b - c + a;
}

/**
 * Sauvola threshold. Kept for the step tests. The recognition path does not
 * call it: the LSTM engine already thresholds, and a second threshold made
 * clean type worse.
 */
export function adaptiveBinarize(src: Gray, window = 15, k = 0.2): Gray {
  const width = src.width;
  const height = src.height;
  const radius = Math.max(1, Math.floor(window / 2));
  const sum = integralOf(src.data, width, height, false);
  const sumSq = integralOf(src.data, width, height, true);
  const data = new Uint8Array(width * height);
  for (let y = 0; y < height; y += 1) {
    const y0 = Math.max(0, y - radius);
    const y1 = Math.min(height - 1, y + radius);
    for (let x = 0; x < width; x += 1) {
      const x0 = Math.max(0, x - radius);
      const x1 = Math.min(width - 1, x + radius);
      const area = (x1 - x0 + 1) * (y1 - y0 + 1);
      const mean = rectSum(sum, width, x0, y0, x1, y1) / area;
      const variance = Math.max(0, rectSum(sumSq, width, x0, y0, x1, y1) / area - mean * mean);
      const threshold = mean * (1 + k * (Math.sqrt(variance) / 128 - 1));
      data[y * width + x] = (src.data[y * width + x] ?? 0) > threshold ? 255 : 0;
    }
  }
  return { width, height, data };
}

function differs(src: Gray, x: number, y: number): number {
  const width = src.width;
  const center = src.data[y * width + x] ?? 0;
  let count = 0;
  for (let dy = -1; dy <= 1; dy += 1) {
    for (let dx = -1; dx <= 1; dx += 1) {
      if (dx === 0 && dy === 0) continue;
      const xx = x + dx;
      const yy = y + dy;
      if (xx < 0 || yy < 0 || xx >= width || yy >= src.height) continue;
      if (Math.abs((src.data[yy * width + xx] ?? 0) - center) >= 60) count += 1;
    }
  }
  return count;
}

/** Share of pixels that disagree with at least seven neighbours. */
export function speckRatio(src: Gray): number {
  const n = src.data.length;
  if (n === 0) return 0;
  let specks = 0;
  for (let y = 0; y < src.height; y += 1) {
    for (let x = 0; x < src.width; x += 1) {
      if (differs(src, x, y) >= 7) specks += 1;
    }
  }
  return specks / n;
}

function medianOf(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)] ?? 0;
}

/** Replace a pixel that disagrees with at least seven neighbours. Strokes stay. */
export function denoise(src: Gray): Gray {
  const data = new Uint8Array(src.data);
  for (let y = 0; y < src.height; y += 1) {
    for (let x = 0; x < src.width; x += 1) {
      if (differs(src, x, y) < 7) continue;
      const neighbours: number[] = [];
      for (let dy = -1; dy <= 1; dy += 1) {
        for (let dx = -1; dx <= 1; dx += 1) {
          if (dx === 0 && dy === 0) continue;
          const xx = x + dx;
          const yy = y + dy;
          if (xx < 0 || yy < 0 || xx >= src.width || yy >= src.height) continue;
          neighbours.push(src.data[yy * src.width + xx] ?? 0);
        }
      }
      if (neighbours.length > 0) data[y * src.width + x] = medianOf(neighbours);
    }
  }
  return { width: src.width, height: src.height, data };
}

function downscaleMax(src: Gray, maxEdge: number): Gray {
  const longest = Math.max(src.width, src.height);
  if (longest <= maxEdge) return src;
  return scaleImage(src, maxEdge / longest);
}

function projectionVariance(
  ink: readonly number[],
  count: number,
  width: number,
  height: number,
  deg: number,
): number {
  const theta = (-deg * Math.PI) / 180;
  const cos = Math.cos(theta);
  const sin = Math.sin(theta);
  const cx = (width - 1) / 2;
  const cy = (height - 1) / 2;
  const span = width + height + 4;
  const mid = Math.floor(span / 2);
  const hist = new Uint32Array(span);
  for (let i = 0; i < count; i += 1) {
    const x = (ink[i * 2] ?? 0) - cx;
    const y = (ink[i * 2 + 1] ?? 0) - cy;
    const bin = mid + Math.round(-x * sin + y * cos);
    if (bin >= 0 && bin < span) hist[bin] = (hist[bin] ?? 0) + 1;
  }
  let sum = 0;
  let square = 0;
  for (let i = 0; i < span; i += 1) {
    const value = hist[i] ?? 0;
    sum += value;
    square += value * value;
  }
  const mean = sum / span;
  return square / span - mean * mean;
}

/**
 * Skew in degrees, positive when the ink is rotated counter-clockwise.
 * Returns 0 when no angle beats the upright projection by a clear margin.
 */
export function estimateSkew(src: Gray): number {
  const small = downscaleMax(src, 240);
  const ink: number[] = [];
  for (let y = 0; y < small.height; y += 1) {
    for (let x = 0; x < small.width; x += 1) {
      if ((small.data[y * small.width + x] ?? 255) < INK) ink.push(x, y);
    }
  }
  const count = ink.length / 2;
  const fraction = count / (small.width * small.height);
  if (fraction < 0.002 || fraction > 0.45) return 0;
  let best = 0;
  let bestVar = projectionVariance(ink, count, small.width, small.height, 0);
  const upright = bestVar;
  for (let deg = -7; deg <= 7; deg += 0.5) {
    if (deg === 0) continue;
    const variance = projectionVariance(ink, count, small.width, small.height, deg);
    if (variance > bestVar) {
      bestVar = variance;
      best = deg;
    }
  }
  if (bestVar < upright * 1.08) return 0;
  // Image y grows downward, so the angle that flattens a clockwise tilt is negated.
  return -best;
}

/** The colour most of the page already is. A white frame around gray paper makes the recogniser skip the text. */
function paperColor(src: Gray): number {
  const hist = new Uint32Array(256);
  for (let i = 0; i < src.data.length; i += 1) {
    const sample = src.data[i] ?? 255;
    hist[sample] = (hist[sample] ?? 0) + 1;
  }
  const mid = Math.floor(src.data.length / 2);
  let seen = 0;
  for (let value = 0; value < 256; value += 1) {
    seen += hist[value] ?? 0;
    if (seen > mid) return value;
  }
  return 255;
}

/** Rotate content counter-clockwise. New corners keep the page colour. */
export function rotate(src: Gray, degrees: number): Gray {
  if (Math.abs(degrees) < 0.05) return src;
  const theta = (degrees * Math.PI) / 180;
  const cos = Math.cos(theta);
  const sin = Math.sin(theta);
  const width = Math.max(1, Math.ceil(src.width * Math.abs(cos) + src.height * Math.abs(sin)));
  const height = Math.max(1, Math.ceil(src.width * Math.abs(sin) + src.height * Math.abs(cos)));
  const data = new Uint8Array(width * height);
  const paper = paperColor(src);
  data.fill(paper);
  const cx = (src.width - 1) / 2;
  const cy = (src.height - 1) / 2;
  const ocx = (width - 1) / 2;
  const ocy = (height - 1) / 2;
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const dx = x - ocx;
      const dy = y - ocy;
      const sx = Math.round(dx * cos + dy * sin + cx);
      const sy = Math.round(-dx * sin + dy * cos + cy);
      if (sx >= 0 && sy >= 0 && sx < src.width && sy < src.height) {
        data[y * width + x] = src.data[sy * src.width + sx] ?? paper;
      }
    }
  }
  return { width, height, data };
}

/** Nearest-neighbour scale, so a stroke stays crisp. */
export function scaleImage(src: Gray, factor: number): Gray {
  if (!Number.isFinite(factor) || factor <= 1.01) return src;
  const width = Math.max(1, Math.round(src.width * factor));
  const height = Math.max(1, Math.round(src.height * factor));
  const data = new Uint8Array(width * height);
  for (let y = 0; y < height; y += 1) {
    const sy = Math.min(src.height - 1, Math.floor((y * src.height) / height));
    for (let x = 0; x < width; x += 1) {
      const sx = Math.min(src.width - 1, Math.floor((x * src.width) / width));
      data[y * width + x] = src.data[sy * src.width + sx] ?? 0;
    }
  }
  return { width, height, data };
}

/** Scale toward `targetDpi`, never past `maxEdge` on the long side. */
export function normalizeDpi(src: Gray, sourceDpi: number, targetDpi = 300, maxEdge = 2000): Gray {
  if (!Number.isFinite(sourceDpi) || sourceDpi <= 0 || sourceDpi >= targetDpi) return src;
  const longest = Math.max(src.width, src.height, 1);
  const factor = Math.min(targetDpi / sourceDpi, maxEdge / longest);
  if (factor <= 1.05) return src;
  return scaleImage(src, factor);
}

export function cropGray(
  src: Gray,
  box: { x0: number; y0: number; x1: number; y1: number },
  pad = 0,
): Gray {
  const x0 = Math.max(0, Math.floor(Math.min(box.x0, box.x1)) - pad);
  const y0 = Math.max(0, Math.floor(Math.min(box.y0, box.y1)) - pad);
  const x1 = Math.min(src.width, Math.ceil(Math.max(box.x0, box.x1)) + pad);
  const y1 = Math.min(src.height, Math.ceil(Math.max(box.y0, box.y1)) + pad);
  const width = Math.max(1, x1 - x0);
  const height = Math.max(1, y1 - y0);
  const data = new Uint8Array(width * height);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      data[y * width + x] = src.data[(y0 + y) * src.width + (x0 + x)] ?? 255;
    }
  }
  return { width, height, data };
}

/** Median height of ink components. Specks of one pixel are ignored. 0 means no ink. */
export function medianInkHeight(src: Gray): number {
  const width = src.width;
  const seen = new Uint8Array(src.data.length);
  const heights: number[] = [];
  const stack: number[] = [];
  for (let start = 0; start < src.data.length; start += 1) {
    if (seen[start] === 1 || (src.data[start] ?? 255) >= INK) continue;
    seen[start] = 1;
    stack.push(start);
    let minY = Math.floor(start / width);
    let maxY = minY;
    let area = 0;
    while (stack.length > 0) {
      const index = stack.pop();
      if (index === undefined) break;
      area += 1;
      const x = index % width;
      const y = Math.floor(index / width);
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
      const next = [index - 1, index + 1, index - width, index + width];
      for (const candidate of next) {
        if (candidate < 0 || candidate >= src.data.length || seen[candidate] === 1) continue;
        const cx = candidate % width;
        const cy = Math.floor(candidate / width);
        if (Math.abs(cx - x) + Math.abs(cy - y) !== 1) continue;
        if ((src.data[candidate] ?? 255) >= INK) continue;
        seen[candidate] = 1;
        stack.push(candidate);
      }
    }
    if (area >= 4) heights.push(maxY - minY + 1);
  }
  if (heights.length === 0) return 0;
  heights.sort((a, b) => a - b);
  return heights[Math.floor(heights.length / 2)] ?? 0;
}
