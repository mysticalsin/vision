/// <reference lib="webworker" />

import type { PreTrainedModel, Processor } from '@huggingface/transformers';
import {
  GLM_CACHE_NAME,
  GLM_OCR_REVISION,
  GLM_WEIGHT_FILES,
  LAYOUT_SIDE,
  glmInvented,
  blankMasks,
  layoutRegions,
  layoutTensor,
  readingRegions,
  repeatLoopCount,
  weightMatches,
  weightUrl,
} from '@vision/core';

interface ReadMessage {
  type: 'read';
  index: number;
  buffer: ArrayBuffer;
}

interface DoneMessage {
  type: 'done';
  index: number;
  text: string;
  repeatLoops: number;
  invented: boolean;
  meanLogprob: null;
}

interface FallbackMessage {
  type: 'fallback';
  index: number;
}

const scope = self as unknown as DedicatedWorkerGlobalScope;

interface Loaded {
  processor: Processor;
  model: PreTrainedModel;
  layout: {
    run(feeds: Record<string, unknown>): Promise<Record<string, { data: Float32Array }>>;
  };
}

let session: Promise<Loaded> | null = null;

async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', bytes.buffer as ArrayBuffer);
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, '0')).join('');
}

async function verified(url: string): Promise<Uint8Array> {
  const file = GLM_WEIGHT_FILES.find((entry) => weightUrl(entry) === url);
  const cache = await caches.open(GLM_CACHE_NAME);
  const hit = await cache.match(url);
  if (!hit || !file) throw new Error('weight missing');
  const bytes = new Uint8Array(await hit.arrayBuffer());
  const hash = await sha256Hex(bytes);
  if (!weightMatches(file, bytes, hash)) {
    await cache.delete(url);
    throw new Error('weight mismatch');
  }
  return bytes;
}

async function installSplitWasm(ort: { env: { wasm: Record<string, unknown> } }): Promise<void> {
  const response = await fetch('/assets/bundle-parts.json');
  if (!response.ok) return;
  const manifest = (await response.json()) as {
    files: { name: string; parts: string[] }[];
  };
  const wasm = manifest.files.find(
    (file) => file.name.includes('jsep') && file.name.endsWith('.wasm'),
  );
  const factory = manifest.files.find(
    (file) => file.name.includes('jsep') && file.name.endsWith('.mjs'),
  );
  if (!wasm) return;
  const chunks = await Promise.all(
    wasm.parts.map(
      async (part) => new Uint8Array(await (await fetch(`/assets/${part}`)).arrayBuffer()),
    ),
  );
  const binary = new Uint8Array(chunks.reduce((sum, chunk) => sum + chunk.byteLength, 0));
  let offset = 0;
  for (const chunk of chunks) {
    binary.set(chunk, offset);
    offset += chunk.byteLength;
  }
  const blob = URL.createObjectURL(new Blob([binary], { type: 'application/wasm' }));
  ort.env.wasm['wasmBinary'] = binary;
  ort.env.wasm['wasmPaths'] = {
    wasm: blob,
    mjs: factory?.parts[0] ? `/assets/${factory.parts[0]}` : blob,
  };
}

async function load(): Promise<Loaded> {
  session ??= (async (): Promise<Loaded> => {
    const layoutFile = GLM_WEIGHT_FILES.find((file) => file.path === 'inference.onnx');
    if (!layoutFile) throw new Error('weight missing');
    const layoutBytes = await verified(weightUrl(layoutFile));
    const ort = await import('onnxruntime-web');
    await installSplitWasm(ort as unknown as { env: { wasm: Record<string, unknown> } });
    const layout = (await ort.InferenceSession.create(layoutBytes, {
      executionProviders: ['webgpu', 'wasm'],
    })) as Loaded['layout'];
    const runtime = await import('@huggingface/transformers');
    runtime.env.cacheKey = GLM_CACHE_NAME;
    const processor = await runtime.AutoProcessor.from_pretrained('onnx-community/GLM-OCR-ONNX', {
      revision: GLM_OCR_REVISION,
    });
    const model = await runtime.AutoModelForImageTextToText.from_pretrained(
      'onnx-community/GLM-OCR-ONNX',
      {
        revision: GLM_OCR_REVISION,
        device: 'webgpu',
        dtype: 'q4f16',
      },
    );
    return { processor, model, layout };
  })();
  if (session === null) throw new Error('weight missing');
  return session;
}

async function recognise(buffer: ArrayBuffer): Promise<string> {
  const loaded = await load();
  const runtime = await import('@huggingface/transformers');
  const image = await runtime.RawImage.read(new Blob([buffer]));
  const resized = await image.resize(LAYOUT_SIDE, LAYOUT_SIDE);
  const tensor = layoutTensor(resized.data, resized.width, resized.height, resized.channels);
  const ort = await import('onnxruntime-web');
  const feeds = {
    im_shape: new ort.Tensor('float32', Float32Array.from([LAYOUT_SIDE, LAYOUT_SIDE]), [1, 2]),
    image: new ort.Tensor('float32', tensor, [1, 3, LAYOUT_SIDE, LAYOUT_SIDE]),
    scale_factor: new ort.Tensor('float32', Float32Array.from([1, 1]), [1, 2]),
  };
  const output = await loaded.layout.run(feeds);
  const rows = output['fetch_name_0']?.data ?? new Float32Array();
  let regions = readingRegions(layoutRegions(rows, image.width, image.height));
  if (regions.length === 0) {
    regions = [
      {
        label: 'text',
        score: 1,
        x: 0,
        y: 0,
        width: image.width,
        height: image.height,
        order: 0,
        prompt: 'Text Recognition:',
        masks: [],
      },
    ];
  }
  const parts: string[] = [];
  for (const region of regions) {
    const x0 = Math.max(0, Math.floor(region.x));
    const y0 = Math.max(0, Math.floor(region.y));
    const crop = await image.crop([
      x0,
      y0,
      Math.min(image.width, Math.ceil(region.x + region.width)),
      Math.min(image.height, Math.ceil(region.y + region.height)),
    ]);
    blankMasks(crop.data, crop.width, crop.height, crop.channels, region.masks, x0, y0);
    const messages = [
      { role: 'user', content: [{ type: 'image' }, { type: 'text', text: region.prompt }] },
    ];
    const prompt = loaded.processor.apply_chat_template(messages, {
      add_generation_prompt: true,
      enable_thinking: false,
    } as Parameters<Processor['apply_chat_template']>[1]);
    const longest = Math.max(crop.width, crop.height);
    const fitted =
      longest <= 768
        ? crop
        : await crop.resize(
            Math.max(1, Math.round((crop.width * 768) / longest)),
            Math.max(1, Math.round((crop.height * 768) / longest)),
          );
    const inputs = await loaded.processor(prompt, fitted);
    const generated = (await loaded.model.generate({
      ...inputs,
      max_new_tokens: 2048,
      do_sample: false,
    })) as { slice(start: null, range: [number, null]): unknown };
    const start = inputs.input_ids.dims.at(-1) ?? 0;
    const decoded = loaded.processor.batch_decode(
      generated.slice(null, [start, null]) as Parameters<Processor['batch_decode']>[0],
      { skip_special_tokens: true },
    );
    const text = (decoded[0] ?? '').trim();
    if (text !== '') parts.push(text);
  }
  return parts.join('\n\n');
}

scope.onmessage = (event: MessageEvent<ReadMessage>) => {
  const message = event.data;
  if (message.type !== 'read') return;
  void recognise(message.buffer)
    .then((text) => {
      const done: DoneMessage = {
        type: 'done',
        index: message.index,
        text,
        repeatLoops: repeatLoopCount(text),
        invented: glmInvented(text),
        meanLogprob: null,
      };
      scope.postMessage(done);
    })
    .catch(() => {
      const fallback: FallbackMessage = { type: 'fallback', index: message.index };
      scope.postMessage(fallback);
    });
};
