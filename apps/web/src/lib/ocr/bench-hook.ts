import { joinPages, type PageText } from '@/lib/ocr/layout';
import { openEnglishWorker, recogniseBenchBlob, renderPdfPages } from '@/lib/knowledge-ocr';
import type { PageRead } from '@/lib/ocr/run';

export interface BenchRequest {
  bytesB64: string;
  mime: string;
  mode: 'baseline' | 'upgraded';
  kind: 'image' | 'pdf';
  runs: number;
}

export interface BenchResponse {
  texts: string[];
  timesMs: number[];
  pipelineBytes: number;
  steps: string[];
  heapBytes: number | null;
  confidences: number[];
}

interface HeapMemory {
  usedJSHeapSize: number;
}

function heapBytes(): number | null {
  const memory = (performance as Performance & { memory?: HeapMemory }).memory;
  return memory ? memory.usedJSHeapSize : null;
}

function decode64(value: string): Uint8Array {
  const binary = atob(value);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  return bytes;
}

let worker: Awaited<ReturnType<typeof openEnglishWorker>> | null = null;

async function once(
  blobs: readonly Blob[],
  mode: BenchRequest['mode'],
): Promise<{ text: string; bytes: number; steps: string[]; confidence: number }> {
  let reader = worker ?? (await openEnglishWorker());
  worker = reader;
  const parts: PageText[] = [];
  let bytes = 0;
  const steps = new Set<string>();
  let confidence = 100;
  for (const blob of blobs) {
    const page: PageRead = await recogniseBenchBlob(blob, mode, reader, {
      recreate: async () => {
        reader = await openEnglishWorker();
        worker = reader;
        return reader;
      },
    });
    parts.push({ text: page.text, table: page.table });
    bytes = Math.max(bytes, page.pipelineBytes);
    for (const step of page.steps) steps.add(step);
    confidence = Math.min(confidence, page.confidence);
  }
  return {
    text: joinPages(parts),
    bytes,
    steps: [...steps],
    confidence: parts.length === 0 ? 0 : confidence,
  };
}

/** Registers the recognition check. It does not read storage and does not fetch until called. */
export function attachOcrBench(): void {
  const target = window as Window & {
    __ocrBench?: (request: BenchRequest) => Promise<BenchResponse>;
  };
  if (target.__ocrBench) return;
  target.__ocrBench = async (request) => {
    const decoded = decode64(request.bytesB64);
    const bytes = new Uint8Array(decoded.byteLength);
    bytes.set(decoded);
    const file = new File([bytes], request.kind === 'pdf' ? 'pages.pdf' : 'page.png', {
      type: request.mime,
    });
    const blobs = request.kind === 'pdf' ? await renderPdfPages(file) : [file];
    await once(blobs, request.mode);
    const texts: string[] = [];
    const timesMs: number[] = [];
    const confidences: number[] = [];
    let pipelineBytes = 0;
    let steps: string[] = [];
    let heapPeak = heapBytes();
    for (let run = 0; run < request.runs; run += 1) {
      const start = performance.now();
      const page = await once(blobs, request.mode);
      timesMs.push(performance.now() - start);
      texts.push(page.text);
      confidences.push(page.confidence);
      pipelineBytes = Math.max(pipelineBytes, page.bytes);
      steps = page.steps;
      const sample = heapBytes();
      if (sample !== null) heapPeak = Math.max(heapPeak ?? 0, sample);
    }
    return { texts, timesMs, pipelineBytes, steps, heapBytes: heapPeak, confidences };
  };
}
