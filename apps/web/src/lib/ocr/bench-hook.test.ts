import { afterEach, describe, expect, it, vi } from 'vitest';
import { attachOcrBench } from './bench-hook';

describe('recognition check', () => {
  afterEach(() => {
    delete (window as Window & { __ocrBench?: unknown }).__ocrBench;
    vi.restoreAllMocks();
  });

  it('attaches without writing storage', () => {
    const set = vi.spyOn(Storage.prototype, 'setItem');
    attachOcrBench();
    attachOcrBench();
    expect(set).not.toHaveBeenCalled();
    expect(typeof (window as Window & { __ocrBench?: unknown }).__ocrBench).toBe('function');
  });
});
