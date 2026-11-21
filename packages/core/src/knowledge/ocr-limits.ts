/**
 * Page caps for the in-app reader. 4 megapixels and 200 pages match the
 * document limits. The side cap stops a thin image from blowing a canvas.
 */

export const OCR_MAX_PIXELS = 4_000_000;
export const OCR_MAX_DIMENSION = 4096;
export const OCR_MAX_PAGES = 200;

const PNG = [137, 80, 78, 71, 13, 10, 26, 10];

export function imageExceedsOcrLimits(bytes: Uint8Array): boolean {
  const size = imageSize(bytes);
  if (!size) return false;
  const { width, height } = size;
  if (width <= 0 || height <= 0) return true;
  if (width > OCR_MAX_DIMENSION || height > OCR_MAX_DIMENSION) return true;
  return width * height > OCR_MAX_PIXELS;
}

function imageSize(bytes: Uint8Array): { width: number; height: number } | null {
  return pngSize(bytes) ?? jpegSize(bytes);
}

function pngSize(bytes: Uint8Array): { width: number; height: number } | null {
  if (bytes.byteLength < 24) return null;
  for (let index = 0; index < PNG.length; index += 1) {
    if (bytes[index] !== PNG[index]) return null;
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (view.getUint32(8) !== 13) return null;
  if (bytes[12] !== 73 || bytes[13] !== 72 || bytes[14] !== 68 || bytes[15] !== 82) return null;
  return { width: view.getUint32(16), height: view.getUint32(20) };
}

function jpegSize(bytes: Uint8Array): { width: number; height: number } | null {
  if (bytes.byteLength < 11 || bytes[0] !== 0xff || bytes[1] !== 0xd8) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let index = 2;
  while (index + 8 < bytes.byteLength) {
    if (bytes[index] !== 0xff) {
      index += 1;
      continue;
    }
    const marker = bytes[index + 1] ?? 0;
    if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd9)) {
      index += 2;
      continue;
    }
    if (index + 4 > bytes.byteLength) return null;
    const size = view.getUint16(index + 2);
    if (
      marker >= 0xc0 &&
      marker <= 0xcf &&
      marker !== 0xc4 &&
      marker !== 0xc8 &&
      marker !== 0xcc &&
      index + 9 <= bytes.byteLength
    ) {
      return { height: view.getUint16(index + 5), width: view.getUint16(index + 7) };
    }
    if (size < 2) return null;
    index += 2 + size;
  }
  return null;
}
