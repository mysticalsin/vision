/**
 * The worker is the inference boundary. It does not fetch before Allow, and a
 * unit test never loads the real model.
 */
import { describe, expect, it, vi } from 'vitest';
import { createOcrWorkerSession } from './worker';

describe('ocr worker', () => {
  it('does not fetch before Allow', async () => {
    const fetchImpl = vi.fn();
    const session = createOcrWorkerSession({ fetchImpl: fetchImpl as unknown as typeof fetch });
    const reply = await session.handle({
      type: 'load',
      allowed: false,
      origin: 'https://vision.test',
    });
    expect(reply).toMatchObject({ type: 'needs-allow' });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('does not call the model until a load has finished', async () => {
    const infer = vi.fn();
    const session = createOcrWorkerSession({ infer });
    const reply = await session.handle({
      type: 'read',
      page: Uint8Array.of(1, 2),
      mediaType: 'image/png',
    });
    expect(reply).toEqual({ type: 'error', message: 'The in-app reader is not loaded.' });
    expect(infer).not.toHaveBeenCalled();
  });

  it('returns the mocked read and does not fetch when the files are already supplied', async () => {
    const infer = vi.fn(async () => ({
      text: 'Harbour',
      tokens: ['Harbour'],
      confidence: 88 as number | null,
    }));
    const fetchImpl = vi.fn();
    const session = createOcrWorkerSession({
      infer,
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });
    const loaded = await session.handle({
      type: 'load',
      allowed: true,
      origin: 'https://vision.test',
      files: [],
    });
    expect(loaded).toMatchObject({ type: 'loaded' });
    expect(fetchImpl).not.toHaveBeenCalled();
    const reply = await session.handle({
      type: 'read',
      page: Uint8Array.of(9),
      mediaType: 'image/png',
    });
    expect(reply).toEqual({
      type: 'page',
      text: 'Harbour',
      tokens: ['Harbour'],
      confidence: 88,
    });
    expect(infer).toHaveBeenCalledTimes(1);
  });
});
