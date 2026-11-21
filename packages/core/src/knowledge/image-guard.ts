/** Shared raster limits. The browser and the upload route both use these. */

export const MAX_RASTER_BYTES = 25 * 1024 * 1024;
export const MAX_RASTER_PIXELS = 40_000_000;

export const IMAGE_TOO_LARGE = 'That file is too large';
export const IMAGE_UNSUPPORTED = "This image type isn't supported";

export type RasterGuard =
  | { ok: true; width: number; height: number }
  | { ok: false; reason: 'too-large' | 'unsupported' };

function pngSize(bytes: Uint8Array): { width: number; height: number } | null {
  const signature = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  if (bytes.length < 24 || signature.some((byte, index) => bytes[index] !== byte)) return null;
  if (bytes[12] !== 0x49 || bytes[13] !== 0x48 || bytes[14] !== 0x44 || bytes[15] !== 0x52) {
    return null;
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  return { width: view.getUint32(16), height: view.getUint32(20) };
}

function u16(bytes: Uint8Array, offset: number, little: boolean): number {
  const first = bytes[offset] ?? 0;
  const second = bytes[offset + 1] ?? 0;
  return little ? first | (second << 8) : (first << 8) | second;
}

function u32(bytes: Uint8Array, offset: number, little: boolean): number {
  const a = bytes[offset] ?? 0;
  const b = bytes[offset + 1] ?? 0;
  const c = bytes[offset + 2] ?? 0;
  const d = bytes[offset + 3] ?? 0;
  return little ? a | (b << 8) | (c << 16) | (d << 24) : (a << 24) | (b << 16) | (c << 8) | d;
}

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
  let offset = 6 + u32(segment, 10, little);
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

function declaredSize(bytes: Uint8Array): { width: number; height: number } | null {
  return pngSize(bytes) ?? jpegSize(bytes);
}

/**
 * Byte length, then a PNG or JPEG header, then the pixel count.
 * Anything else is unsupported and must not be decoded.
 */
export function guardRasterBytes(bytes: Uint8Array): RasterGuard {
  if (bytes.byteLength > MAX_RASTER_BYTES) return { ok: false, reason: 'too-large' };
  const size = declaredSize(bytes);
  if (!size) return { ok: false, reason: 'unsupported' };
  if (
    size.width < 1 ||
    size.height < 1 ||
    size.width > 1_000_000 ||
    size.height > 1_000_000 ||
    size.width * size.height > MAX_RASTER_PIXELS
  ) {
    return { ok: false, reason: 'too-large' };
  }
  return { ok: true, width: size.width, height: size.height };
}

/** Pixels a page would become when drawn at `targetWidth`. */
export function renderedPagePixels(widthPt: number, heightPt: number, targetWidth: number): number {
  if (!(widthPt > 0) || !(heightPt > 0) || !(targetWidth > 0)) return Number.POSITIVE_INFINITY;
  return targetWidth * (targetWidth * (heightPt / widthPt));
}
