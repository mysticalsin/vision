import type { Gray } from './types';

function pending(): never {
  throw new Error('not implemented');
}

export function grayscale(_rgba: ArrayLike<number>, _width: number, _height: number): Gray {
  return pending();
}
export function luminanceStd(_src: Gray): number {
  return pending();
}
export function contrastStretch(_src: Gray): Gray {
  return pending();
}
export function adaptiveBinarize(_src: Gray, _window?: number, _k?: number): Gray {
  return pending();
}
export function speckRatio(_src: Gray): number {
  return pending();
}
export function denoise(_src: Gray): Gray {
  return pending();
}
export function estimateSkew(_src: Gray): number {
  return pending();
}
export function rotate(_src: Gray, _degrees: number): Gray {
  return pending();
}
export function scaleImage(_src: Gray, _factor: number): Gray {
  return pending();
}
export function normalizeDpi(_src: Gray, _sourceDpi: number, _targetDpi?: number, _maxEdge?: number): Gray {
  return pending();
}
export function cropGray(
  _src: Gray,
  _box: { x0: number; y0: number; x1: number; y1: number },
  _pad?: number,
): Gray {
  return pending();
}
export function medianInkHeight(_src: Gray): number {
  return pending();
}
