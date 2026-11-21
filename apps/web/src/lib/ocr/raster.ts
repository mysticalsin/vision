import type { Gray } from './types';

interface Drawable {
  width: number;
  height: number;
  getContext(kind: '2d', options?: { willReadFrequently?: boolean }): RasterContext | null;
}

interface RasterContext {
  drawImage(source: CanvasImageSource, x: number, y: number): void;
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

/** Decode a same-origin image. Throws when the page has no canvas. */
export async function decodeRgba(
  blob: Blob,
): Promise<{ width: number; height: number; data: Uint8ClampedArray }> {
  const bitmap = await createImageBitmap(blob);
  try {
    const canvas = canvasOf(bitmap.width, bitmap.height);
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) throw new Error('canvas');
    ctx.drawImage(bitmap, 0, 0);
    const image = ctx.getImageData(0, 0, bitmap.width, bitmap.height);
    return { width: bitmap.width, height: bitmap.height, data: image.data };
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
