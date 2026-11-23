import { describe, expect, it } from 'vitest';
import { withRetentionLock } from './retention-lock';

describe('withRetentionLock', () => {
  it('lets only one retention writer in at a time', async () => {
    let inside = 0;
    let max = 0;
    const hold = () =>
      withRetentionLock(async () => {
        inside += 1;
        max = Math.max(max, inside);
        await new Promise((resolve) => setTimeout(resolve, 40));
        inside -= 1;
      });
    await Promise.all([hold(), hold(), hold()]);
    expect(max).toBe(1);
  });
});
