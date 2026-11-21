/**
 * The processor and the model are loaded once for a document, then disposed.
 */
import { describe, expect, it, vi } from 'vitest';
import { openOcrReader } from './worker';

describe('openOcrReader', () => {
  it('loads the processor and the model once, then disposes both', async () => {
    const disposeProcessor = vi.fn(async () => undefined);
    const disposeModel = vi.fn(async () => undefined);
    const processorFrom = vi.fn(async () => ({
      dispose: disposeProcessor,
      apply_chat_template: () => 'prompt',
      _call: async () => ({ input_ids: { dims: [1, 2], slice() {} } }),
      batch_decode: () => ['Harbour note'],
    }));
    const modelFrom = vi.fn(async () => ({
      dispose: disposeModel,
      generate: async () => ({ dims: [1, 4], slice: () => ({ dims: [1, 2] }) }),
    }));
    const env = {
      allowRemoteModels: false,
      allowLocalModels: true,
      useBrowserCache: true,
      useFS: true,
      useFSCache: true,
      useWasmCache: true,
      remoteHost: '',
      remotePathTemplate: '',
      fetch: async () => new Response(null, { status: 404 }),
      backends: { onnx: { wasm: { wasmPaths: '' } } },
    };
    const reader = await openOcrReader({
      origin: 'https://vision.test',
      models: new Map(),
      module: {
        env,
        AutoProcessor: { from_pretrained: processorFrom },
        AutoModelForImageTextToText: { from_pretrained: modelFrom },
        RawImage: { fromBlob: async () => ({}) },
      },
    });
    const page = {
      page: Uint8Array.of(1, 2, 3),
      mediaType: 'image/png' as const,
      models: new Map<string, Uint8Array>(),
      origin: 'https://vision.test',
    };
    await reader.read(page);
    await reader.read(page);
    await reader.dispose();
    expect(processorFrom).toHaveBeenCalledTimes(1);
    expect(modelFrom).toHaveBeenCalledTimes(1);
    expect(disposeProcessor).toHaveBeenCalledTimes(1);
    expect(disposeModel).toHaveBeenCalledTimes(1);
  });
});
