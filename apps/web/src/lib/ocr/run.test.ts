import { afterEach, describe, expect, it, vi } from 'vitest';
import { readPage, type PageReader } from './run';

describe('unreadable images', () => {
  it('does not hand the raw bytes to the recogniser', async () => {
    let calls = 0;
    const reader: PageReader = {
      recognize: async () => {
        calls += 1;
        return { data: { text: 'raw', confidence: 90, blocks: null } };
      },
    };
    const bytes = new Uint8Array([1, 2, 3]);
    await expect(readPage(reader, new Blob([bytes.buffer]), 'upgraded')).rejects.toThrow(
      "This image type isn't supported",
    );
    expect(calls).toBe(0);
  });
});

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

  it(
    'stops at 20 seconds and ignores a result that arrives afterwards',
    async () => {
      vi.useFakeTimers();
      let resolveWork: (value: { data: { text: string; confidence: number; blocks: null } }) => void =
        () => undefined;
      let terminated = 0;
      const reader: PageReader = {
        recognize: () =>
          new Promise((resolve) => {
            resolveWork = resolve;
          }),
        terminate: async () => {
          terminated += 1;
        },
      };
      const raw = new ArrayBuffer(1);
      new Uint8Array(raw)[0] = 1;
      let settled = '';
      const pending = readPage(reader, new Blob([raw]), 'baseline');
      void pending.then(
        (page) => {
          settled = page.text;
        },
        () => {
          settled = 'timeout';
        },
      );
      await vi.advanceTimersByTimeAsync(19_999);
      expect(settled).toBe('');
      await vi.advanceTimersByTimeAsync(1);
      resolveWork({ data: { text: 'late', confidence: 99, blocks: null } });
      await expect(pending).rejects.toThrow('That file took too long');
      expect(settled).toBe('timeout');
      expect(terminated).toBe(1);
    },
    1_000,
  );
});
