import { describe, expect, it } from 'vitest';
import { videoPath } from './library';

describe('videoPath', () => {
  it('keeps a jump to the start of the video', () => {
    expect(videoPath('V1', 0)).toBe('/videos/V1?t=0');
    expect(videoPath('V1', 1500)).toBe('/videos/V1?t=1500');
    expect(videoPath('V1', null)).toBe('/videos/V1');
    expect(videoPath('V1')).toBe('/videos/V1');
  });
});
