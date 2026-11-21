import { MAX_RASTER_BYTES, MAX_RASTER_PIXELS, guardRasterBytes } from '@vision/core';
import type { Gray } from './types';

/** Above this many pixels the file is refused before it is decoded. */
export const MAX_IMAGE_PIXELS = MAX_RASTER_PIXELS;

export class ImageTypeError extends Error {
  constructor() {
    super("This image type isn't supported");
    this.name = 'ImageTypeError';
  }
}

/** Long edge of the canvas that is read into memory. */
export const DECODE_LONG_EDGE = 2_000;

export class ImageTooLargeError extends Error {
  constructor() {
    super('That file is too large');
    this.name = 'ImageTooLargeError';
  }
}

interface Drawable {
  width: number;
  height: number;
  getContext(kind: '2d', options?: { willReadFrequently?: boolean }): RasterContext | null;
}

interface RasterContext {
  drawImage(source: CanvasImageSource, x: number, y: number, width: number, height: number): void;
  getImageData(x: number, y: number, width: number, height: number): ImageData;
  putImageData(data: ImageData, x: number, y: number): void;
}

function canvasOf(width: number, height: number): Drawable {
  if (typeof OffscreenCanvas !== 'undefined') return new OffscreenCanvas(width, height);
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  return canvas;
}

function u32(bytes: Uint8Array, offset: number): number {
  return new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint32(offset);
}

function pngSize(bytes: Uint8Array): { width: number; height: number } | null {
  const signature = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  if (bytes.length < 24 || signature.some((byte, index) => bytes[index] !== byte)) return null;
  if (bytes[12] !== 0x49 || bytes[13] !== 0x48 || bytes[14] !== 0x44 || bytes[15] !== 0x52) {
    return null;
  }
  return { width: u32(bytes, 16), height: u32(bytes, 20) };
}

function u16(bytes: Uint8Array, offset: number, little: boolean): number {
  const first = bytes[offset] ?? 0;
  const second = bytes[offset + 1] ?? 0;
  return little ? first | (second << 8) : (first << 8) | second;
}

function u32le(bytes: Uint8Array, offset: number, little: boolean): number {
  const a = bytes[offset] ?? 0;
  const b = bytes[offset + 1] ?? 0;
  const c = bytes[offset + 2] ?? 0;
  const d = bytes[offset + 3] ?? 0;
  return little ? a | (b << 8) | (c << 16) | (d << 24) : (a << 24) | (b << 16) | (c << 8) | d;
}

/** Orientation 5 through 8 turns the stored frame on its side. */
function exifOrientation(segment: Uint8Array): number | null {
  if (
    segment.length < 8 ||
    segment[0] !== 0x45 ||
    segment[1] !== 0x78 ||
    segment[2] !== 0x69 ||
    segment[3] !== 0x66 ||
    segment[4] !== 0 ||
    segment[5] !== 0
  ) {
    return null;
  }
  const little = segment[6] === 0x49 && segment[7] === 0x49;
  const big = segment[6] === 0x4d && segment[7] === 0x4d;
  if (!little && !big) return null;
  if (u16(segment, 8, little) !== 42) return null;
  let offset = 6 + u32le(segment, 10, little);
  if (offset + 2 > segment.length) return null;
  const count = u16(segment, offset, little);
  offset += 2;
  for (let index = 0; index < count; index += 1) {
    const entry = offset + index * 12;
    if (entry + 12 > segment.length) return null;
    if (u16(segment, entry, little) !== 0x0112) continue;
    return u16(segment, entry + 8, little);
  }
  return null;
}

function jpegSize(bytes: Uint8Array): { width: number; height: number } | null {
  if (bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8) return null;
  let offset = 2;
  let orientation = 1;
  while (offset + 8 < bytes.length) {
    if (bytes[offset] !== 0xff) return null;
    const marker = bytes[offset + 1] ?? 0;
    if (marker === 0xd9) return null;
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd8)) {
      offset += 2;
      continue;
    }
    const length = ((bytes[offset + 2] ?? 0) << 8) | (bytes[offset + 3] ?? 0);
    if (length < 2 || offset + 2 + length > bytes.length) return null;
    if (marker === 0xe1) {
      const found = exifOrientation(bytes.subarray(offset + 4, offset + 2 + length));
      if (found !== null) orientation = found;
    }
    const sof =
      marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc;
    if (sof) {
      const height = ((bytes[offset + 5] ?? 0) << 8) | (bytes[offset + 6] ?? 0);
      const width = ((bytes[offset + 7] ?? 0) << 8) | (bytes[offset + 8] ?? 0);
      if (width > 0 && height > 0) {
        return orientation >= 5 && orientation <= 8
          ? { width: height, height: width }
          : { width, height };
      }
    }
    offset += 2 + length;
  }
  return null;
}

/** Width and height from the file header. Null when the type is not PNG or JPEG. */
export function declaredImageSize(bytes: Uint8Array): { width: number; height: number } | null {
  return pngSize(bytes) ?? jpegSize(bytes);
}

export function assertImagePixels(width: number, height: number): void {
  if (!Number.isFinite(width) || !Number.isFinite(height) || width < 1 || height < 1) {
    throw new ImageTooLargeError();
  }
  if (width > 1_000_000 || height > 1_000_000 || width * height > MAX_IMAGE_PIXELS) {
    throw new ImageTooLargeError();
  }
}

/** Fit the long edge to {@link DECODE_LONG_EDGE} before pixels are copied out. */
export function targetDecodeSize(width: number, height: number): { width: number; height: number } {
  const longEdge = Math.max(width, height);
  if (longEdge <= DECODE_LONG_EDGE) return { width, height };
  const scale = DECODE_LONG_EDGE / longEdge;
  return {
    width: Math.max(1, Math.round(width * scale)),
    height: Math.max(1, Math.round(height * scale)),
  };
}

/** Decode a same-origin image. Throws when the page has no canvas. */
export async function decodeRgba(
  blob: Blob,
): Promise<{ width: number; height: number; data: Uint8ClampedArray }> {
  if (blob.size > MAX_RASTER_BYTES) throw new ImageTooLargeError();
  const guard = guardRasterBytes(new Uint8Array(await blob.arrayBuffer()));
  if (!guard.ok) {
    throw guard.reason === 'too-large' ? new ImageTooLargeError() : new ImageTypeError();
  }
  const bitmap = await createImageBitmap(blob);
  try {
    assertImagePixels(bitmap.width, bitmap.height);
    const size = targetDecodeSize(bitmap.width, bitmap.height);
    const canvas = canvasOf(size.width, size.height);
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) throw new Error('canvas');
    ctx.drawImage(bitmap, 0, 0, size.width, size.height);
    const image = ctx.getImageData(0, 0, size.width, size.height);
    return { width: size.width, height: size.height, data: image.data };
  } finally {
    bitmap.close();
  }
}

export async function encodeGrayPng(image: Gray): Promise<Blob> {
  const canvas = canvasOf(image.width, image.height);
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('canvas');
  const rgba = new Uint8ClampedArray(image.width * image.height * 4);
  for (let index = 0; index < image.data.length; index += 1) {
    const value = image.data[index] ?? 0;
    rgba[index * 4] = value;
    rgba[index * 4 + 1] = value;
    rgba[index * 4 + 2] = value;
    rgba[index * 4 + 3] = 255;
  }
  ctx.putImageData(new ImageData(rgba, image.width, image.height), 0, 0);
  if (canvas instanceof OffscreenCanvas) return canvas.convertToBlob({ type: 'image/png' });
  const element = canvas as HTMLCanvasElement;
  const blob = await new Promise<Blob | null>((resolve) => element.toBlob(resolve, 'image/png'));
  if (!blob) throw new Error('png');
  return blob;
}
