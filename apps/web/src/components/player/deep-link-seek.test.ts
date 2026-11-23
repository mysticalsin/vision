import { describe, expect, it } from 'vitest';
import { resumeSeekReady } from './resume-seek';

describe('a 4 second deep link', () => {
  it('seeks to 4s once the first segment covers it and nothing is in flight', () => {
    // ?t=4000. The player sets currentTime to startSeconds when this is ready.
    const ready = resumeSeekReady({
      startSeconds: 4,
      readyState: 1,
      seeking: false,
      inflight: 0,
      buffered: [[0.2, 6]],
      currentTime: 0,
    });
    expect(ready).toBe(true);
  });
});
