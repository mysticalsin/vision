import { afterEach, describe, expect, it, vi } from 'vitest';
import { readPage, type PageReader } from './run';

describe('recognize timeout', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it(
    'terminates and recreates the worker when a page does not finish',
    async () => {
      vi.useFakeTimers();
      let terminated = 0;
      let created = 0;
      const hanging: PageReader = {
        recognize: () => new Promise(() => undefined),
        terminate: async () => {
          terminated += 1;
        },
      };
      const pending = readPage(hanging, new Blob([Uint8Array.of(1)]), 'baseline', {
        timeoutMs: 25,
        recreate: async () => {
          created += 1;
          return {
            recognize: async () => ({ data: { text: '', confidence: 0, blocks: null } }),
          };
        },
      });
      const assertion = expect(pending).rejects.toThrow('That file took too long');
      await vi.advanceTimersByTimeAsync(25);
      await assertion;
      expect(terminated).toBe(1);
      expect(created).toBe(1);
    },
    1_000,
  );
});
