import { describe, expect, it } from 'vitest';
import {
  GLM_CONNECT_HOSTS,
  GLM_WEIGHT_BYTES,
  weightHostAllowed,
  weightMatches,
} from './glm-weights.js';

describe('glm weights', () => {
  it('allows only the two hosts the resolve used', () => {
    expect([...GLM_CONNECT_HOSTS]).toEqual(['huggingface.co', 'us.aws.cdn.hf.co']);
    expect(
      weightHostAllowed(
        'https://huggingface.co/onnx-community/GLM-OCR-ONNX/resolve/main/config.json',
      ),
    ).toBe(true);
    expect(weightHostAllowed('https://us.aws.cdn.hf.co/xet-bridge-us/file')).toBe(true);
    expect(weightHostAllowed('https://cdn-lfs.huggingface.co/file')).toBe(false);
    expect(weightHostAllowed('https://example.com/config.json')).toBe(false);
  });

  it('refuses a file whose sha256 or size differs', () => {
    const entry = { size: 4, sha256: 'a'.repeat(64) };
    expect(weightMatches(entry, new Uint8Array([1, 2, 3, 4]), 'a'.repeat(64))).toBe(true);
    expect(weightMatches(entry, new Uint8Array([1, 2, 3]), 'a'.repeat(64))).toBe(false);
    expect(weightMatches(entry, new Uint8Array([1, 2, 3, 4]), 'b'.repeat(64))).toBe(false);
  });

  it('states the measured download size, not a rounded guess', () => {
    expect(GLM_WEIGHT_BYTES).toBeGreaterThan(700_000_000);
    expect(GLM_WEIGHT_BYTES).toBeLessThan(900_000_000);
  });
});
