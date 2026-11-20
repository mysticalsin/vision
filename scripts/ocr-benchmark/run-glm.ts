/**
 * Acceptance run. Same pinned q4f16 weights as the browser.
 * The session is onnxruntime-node on CPU, through @huggingface/transformers.
 * That is the substitute for the browser's transformers.js WebGPU session.
 *
 *   node --import tsx scripts/ocr-benchmark/run-glm.ts
 */

import { writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  AutoModelForImageTextToText,
  AutoProcessor,
  RawImage,
  env,
  type PreTrainedModel,
  type Processor,
} from '@huggingface/transformers';
import * as ort from 'onnxruntime-node';
import {
  IDENTICAL_RUNS,
  LAYOUT_SIDE,
  characterErrorRate,
  evaluateThresholds,
  blankMasks,
  layoutRegions,
  layoutTensor,
  readingRegions,
  repeatLoopCount,
  scorePages,
  type PageRead,
  type ThresholdVerdict,
} from '@vision/core';
import { pages } from './corpus.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, '..', '..');
const MODEL = join(ROOT, 'node_modules', '.cache', 'glm-ocr', 'onnx-community', 'GLM-OCR-ONNX');
const LAYOUT = join(
  ROOT,
  'node_modules',
  '.cache',
  'glm-ocr',
  'PaddlePaddle',
  'PP-DocLayoutV3_onnx',
  'inference.onnx',
);
const OUT = join(ROOT, 'specs', '006-glm-ocr', 'benchmark');

const SUBSTITUTION =
  'onnxruntime-node CPU through @huggingface/transformers, same pinned q4f16 weights. Not WebGPU.';

interface Loaded {
  processor: Processor;
  model: PreTrainedModel;
  layout: ort.InferenceSession;
}

async function load(): Promise<Loaded> {
  env.allowRemoteModels = false;
  const processor = await AutoProcessor.from_pretrained(MODEL, { local_files_only: true });
  const model = await AutoModelForImageTextToText.from_pretrained(MODEL, {
    local_files_only: true,
    device: 'cpu',
    dtype: 'q4f16',
  });
  const layout = await ort.InferenceSession.create(LAYOUT, { executionProviders: ['cpu'] });
  return { processor, model, layout };
}

/** The uncapped page was killed at about 47 GB. This cap keeps the CPU session inside the machine. */
const LONGEST_EDGE = Number(process.env['OCR_EDGE'] ?? '768');

async function fit(image: RawImage): Promise<RawImage> {
  const longest = Math.max(image.width, image.height);
  if (longest <= LONGEST_EDGE) return image;
  const scale = LONGEST_EDGE / longest;
  return image.resize(
    Math.max(1, Math.round(image.width * scale)),
    Math.max(1, Math.round(image.height * scale)),
  );
}

async function readImage(
  loaded: Loaded,
  imagePath: string,
): Promise<{ text: string; tableHtml: string | null }> {
  const image = await RawImage.read(imagePath);
  const resized = await image.resize(LAYOUT_SIDE, LAYOUT_SIDE);
  const tensor = layoutTensor(resized.data, resized.width, resized.height, resized.channels);
  const output = await loaded.layout.run({
    im_shape: new ort.Tensor('float32', Float32Array.from([LAYOUT_SIDE, LAYOUT_SIDE]), [1, 2]),
    image: new ort.Tensor('float32', tensor, [1, 3, LAYOUT_SIDE, LAYOUT_SIDE]),
    scale_factor: new ort.Tensor('float32', Float32Array.from([1, 1]), [1, 2]),
  });
  const rows = output['fetch_name_0'];
  const data = rows && 'data' in rows ? (rows.data as Float32Array) : new Float32Array();
  let regions = readingRegions(layoutRegions(data, image.width, image.height));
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
  let tableHtml: string | null = null;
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
    const inputs = await loaded.processor(prompt, await fit(crop));
    const generated = (await loaded.model.generate({
      ...inputs,
      max_new_tokens: 512,
      do_sample: false,
    })) as { slice(start: null, range: [number, null]): unknown };
    const start = inputs.input_ids.dims.at(-1) ?? 0;
    const decoded = loaded.processor.batch_decode(
      generated.slice(null, [start, null]) as Parameters<Processor['batch_decode']>[0],
      { skip_special_tokens: true },
    );
    const text = (decoded[0] ?? '').trim();
    if (text !== '') parts.push(text);
    if (region.prompt === 'Table Recognition:' && text.includes('<table')) tableHtml = text;
  }
  return { text: parts.join('\n'), tableHtml };
}

export async function runGlmBenchmark(): Promise<ThresholdVerdict & { reportPath: string }> {
  const baseline = JSON.parse(
    await (await import('node:fs/promises')).readFile(join(OUT, 'tesseract-baseline.json'), 'utf8'),
  ) as { report: Parameters<typeof evaluateThresholds>[0] };
  const loaded = await load();
  const reads: PageRead[] = [];
  const detail: { id: string; seconds: number; hypothesis: string; characterErrorRate: number }[] =
    [];
  const only = process.env['OCR_PAGE'];
  const listed = process.env['OCR_PAGES']?.split(',').filter((id) => id !== '');
  const selected = listed
    ? pages.filter((page) => listed.includes(page.id))
    : only
      ? pages.filter((page) => page.id === only)
      : pages;
  for (const page of selected) {
    const started = performance.now();
    const found = await readImage(loaded, join(OUT, 'pages', `${page.id}.jpg`));
    const seconds = (performance.now() - started) / 1000;
    reads.push({ id: page.id, text: found.text, tableHtml: found.tableHtml, seconds });
    detail.push({
      id: page.id,
      seconds,
      hypothesis: found.text,
      characterErrorRate: characterErrorRate(page.text, found.text),
    });
    process.stdout.write(
      `${page.id} ${seconds.toFixed(1)}s loops ${repeatLoopCount(found.text)}\n`,
    );
  }
  const subset = listed !== undefined || only !== undefined;
  const first = selected[0];
  let identical = false;
  if (first && !subset) {
    const again: string[] = [];
    for (let run = 0; run < IDENTICAL_RUNS; run += 1) {
      const found = await readImage(loaded, join(OUT, 'pages', `${first.id}.jpg`));
      again.push(found.text);
      process.stdout.write(`repeat ${run + 1}/${IDENTICAL_RUNS}\n`);
    }
    identical = again.every((text) => text === again[0]);
  }
  const report = scorePages(subset ? selected : pages, reads);
  const verdict = evaluateThresholds(baseline.report, report, identical);
  const peak = /VmHWM:\s+(\d+)/.exec(
    await (await import('node:fs/promises')).readFile('/proc/self/status', 'utf8'),
  );
  const body = {
    engine: 'glm',
    setup: SUBSTITUTION,
    substitution: SUBSTITUTION,
    longestEdge: LONGEST_EDGE,
    peakRssKb: peak ? Number(peak[1]) : null,
    report,
    pages: detail,
    verdict,
  };
  const reportPath = process.env['OCR_OUT'] ?? join(OUT, 'glm-report.json');
  await writeFile(reportPath, `${JSON.stringify(body, null, 2)}\n`);
  process.stdout.write(
    `${verdict.pass ? 'pass' : 'fail'} edge=${LONGEST_EDGE} peakRssKb=${body.peakRssKb ?? 'n/a'}\n${verdict.reasons.join('\n')}\n`,
  );
  return { ...verdict, reportPath };
}

const invoked =
  process.argv[1] !== undefined && import.meta.url === pathToFileURL(resolve(process.argv[1])).href;
if (invoked) {
  runGlmBenchmark().catch((err: unknown) => {
    process.stderr.write(
      `${err instanceof Error ? (err.stack ?? err.message) : 'glm benchmark failed'}\n`,
    );
    process.exitCode = 1;
  });
}
