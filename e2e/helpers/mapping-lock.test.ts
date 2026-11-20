import { describe, expect, it } from 'vitest';
import { withMappingLock } from './mapping-lock';

describe('withMappingLock', () => {
  it('lets only one mapping writer in at a time', async () => {
    let inside = 0;
    let max = 0;
    const hold = () =>
      withMappingLock(async () => {
        inside += 1;
        max = Math.max(max, inside);
        await new Promise((resolve) => setTimeout(resolve, 40));
        inside -= 1;
      });
    await Promise.all([hold(), hold(), hold()]);
    expect(max).toBe(1);
  });
});
