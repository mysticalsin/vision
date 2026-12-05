import { describe, expect, it } from 'vitest';
import type { Analysis, AnalyzeInput, Transcription } from './ai/types.js';
import type { Customer } from './detection/detect.js';
import {
  failPipeline,
  MEDIA_EVENT_WAIT_MS,
  MEDIA_MAX_WAIT_MS,
  MEDIA_POLL_INTERVAL_MS,
  NonRetryableStepError,
  PipelineError,
  runPipeline,
  type PipelineDeps,
  type StepRunner,
} from './pipeline.js';
import type {
  Ai,
  AnalysisRecord,
  MediaJobs,
  MediaJobStatus,
  NewChunk,
  NewDetection,
  PipelineMedia,
  PipelineStore,
  PipelineVersion,
  SearchIndex,
  Storage,
  StoredAnalysis,
  StorageBody,
} from './ports.js';

const VIDEO = 'VID1';
const VERSION = 'VER1';
const PREFIX = `videos/${VIDEO}/versions/${VERSION}/`;
const NOW = 1_700_000_000_000;

// ------------------------------------------------------------------ fakes

class MemoryStorage implements Storage {
  readonly objects = new Map<string, Uint8Array>();
  async put(key: string, body: StorageBody): Promise<void> {
    if (typeof body === 'string') this.objects.set(key, new TextEncoder().encode(body));
    else if (body instanceof Uint8Array) this.objects.set(key, body);
    else throw new Error('stream bodies are not used in these tests');
  }
  async get(key: string) {
    const bytes = this.objects.get(key);
    if (!bytes) return null;
    return {
      size: bytes.byteLength,
      contentType: 'application/octet-stream',
      etag: 'x',
      body: new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(bytes);
          controller.close();
        },
      }),
    };
  }
  head: Storage['head'] = async () => null;
  async delete() {}
  async deletePrefix() {}
  async list() {
    return [];
  }
  async createMultipart(): Promise<string> {
    throw new Error('unused');
  }
  async uploadPart(): Promise<{ etag: string }> {
    throw new Error('unused');
  }
  async completeMultipart() {}
  async abortMultipart() {}
}

interface ManifestOptions {
  hasAudio?: boolean;
  audioChunks?: number;
  frames?: number;
}

/** Writes the container's outputs (media.json, audio chunks, frames) into storage. */
function writeMediaOutputs(storage: MemoryStorage, options: ManifestOptions = {}): void {
  const { hasAudio = true, audioChunks = 1, frames = 3 } = options;
  const audio = Array.from({ length: audioChunks }, (_, i) => ({
    key: `${PREFIX}analysis/audio/${i}.mp3`,
    startMs: i * 600_000,
    endMs: (i + 1) * 600_000,
  }));
  const frameList = Array.from({ length: frames }, (_, i) => ({
    key: `${PREFIX}frames/${i}.jpg`,
    ms: 500 + i * 1000,
    ocr: [{ text: i === 0 ? 'ACME Logistics' : `Slide ${i}`, conf: 0.99 }],
  }));
  for (const a of audio) storage.objects.set(a.key, new Uint8Array([1, 2, 3]));
  for (const f of frameList) storage.objects.set(f.key, new Uint8Array([9, 9]));
  storage.objects.set(
    `${PREFIX}analysis/media.json`,
    new TextEncoder().encode(
      JSON.stringify({
        durationMs: 10_000,
        width: 854,
        height: 480,
        hasAudio,
        renditions: [],
        posterKey: `${PREFIX}poster.jpg`,
        audioChunks: audio,
        frames: frameList,
      }),
    ),
  );
}

class ScriptedMedia implements MediaJobs {
  readonly started: Parameters<MediaJobs['start']>[0][] = [];
  polls = 0;
  constructor(
    private readonly storage: MemoryStorage,
    private readonly script: MediaJobStatus[],
    private readonly options: ManifestOptions = {},
  ) {}
  async start(job: Parameters<MediaJobs['start']>[0]): Promise<void> {
    this.started.push(job);
    writeMediaOutputs(this.storage, this.options);
  }
  async status(): Promise<MediaJobStatus> {
    const next = this.script[Math.min(this.polls, this.script.length - 1)];
    this.polls += 1;
    return next ?? { state: 'done' };
  }
}

class RecordingAi implements Ai {
  transcribed: { bytes: number; startMs: number }[] = [];
  analyzed: AnalyzeInput[] = [];
  embedded: string[][] = [];
  failAnalyze: Error | null = null;

  async transcribe(audio: ArrayBuffer, startMs: number): Promise<Transcription> {
    this.transcribed.push({ bytes: audio.byteLength, startMs });
    return {
      language: 'en',
      segments: [{ startMs, endMs: startMs + 5000, text: 'Welcome to the ACME Logistics demo.' }],
    };
  }
  async analyze(input: AnalyzeInput): Promise<Analysis> {
    if (this.failAnalyze) throw this.failAnalyze;
    this.analyzed.push(input);
    return {
      title: 'Invoice matching',
      summary: 'How ACME Logistics matches invoices.',
      chapters: [{ startMs: 0, title: 'Intro' }],
      language: 'en',
      serviceLine: 'Data',
      offer: null,
      useCases: ['Finance'],
      newTermSuggestions: [],
      organizations: [
        { name: 'ACME Logistics', source: 'screen', ms: 500, isLikelyCustomer: true },
        { name: 'Globex', source: 'speech', ms: 1200, isLikelyCustomer: true },
      ],
    };
  }
  async embed(texts: string[]): Promise<number[][]> {
    this.embedded.push(texts);
    return texts.map((t) => [t.length, 1]);
  }
}

class MemorySearch implements SearchIndex {
  readonly vectors = new Map<string, { videoId: string; vector: number[] }>();
  async upsert(chunks: { id: string; videoId: string; vector: number[] }[]) {
    for (const c of chunks) this.vectors.set(c.id, { videoId: c.videoId, vector: c.vector });
  }
  async query(): Promise<{ id: string; score: number }[]> {
    return [];
  }
  async deleteByIds(ids: string[]) {
    for (const id of ids) this.vectors.delete(id);
  }
}

class FakeStore implements PipelineStore {
  version: (PipelineVersion & { status: string; error: string | null }) | null = {
    id: VERSION,
    videoId: VIDEO,
    sourceKey: `${PREFIX}source/final.mp4`,
    videoStatus: 'processing',
    status: 'processing',
    error: null,
  };
  media: PipelineMedia | null = null;
  analysis: AnalysisRecord | null = null;
  detections: NewDetection[] = [];
  chunks: NewChunk[] = [];
  customers: Customer[] = [{ id: 'cust-acme', name: 'ACME Logistics', aliases: ['ACME'] }];
  admins = ['admin-1', 'admin-2'];
  notifications: { userId: string; kind: string; versionId: string }[] = [];
  writes = { detections: 0, chunks: 0 };

  async getVersion() {
    return this.version;
  }
  async markProcessing() {
    if (this.version) Object.assign(this.version, { status: 'processing', error: null });
    return { ok: true as const };
  }
  async saveMedia(_: string, media: PipelineMedia) {
    this.media = media;
  }
  async saveAnalysis(_: string, analysis: AnalysisRecord) {
    this.analysis = analysis;
  }
  async getAnalysis(): Promise<StoredAnalysis | null> {
    return this.analysis;
  }
  async loadVocab() {
    return { serviceLines: ['Data', 'Cloud'], offers: ['Audit'], useCases: ['Finance'] };
  }
  async loadCustomers() {
    return this.customers;
  }
  async loadIgnored() {
    return ['microsoft'];
  }
  async replaceDetections(_: unknown, detections: NewDetection[]) {
    this.writes.detections += 1;
    this.detections = detections;
  }
  async chunkIds() {
    return this.chunks.map((c) => c.id);
  }
  async replaceChunks(_: unknown, chunks: NewChunk[]) {
    this.writes.chunks += 1;
    this.chunks = chunks;
  }
  private notify(kind: string) {
    for (const userId of this.admins) {
      if (!this.notifications.some((n) => n.userId === userId && n.kind === kind)) {
        this.notifications.push({ userId, kind, versionId: VERSION });
      }
    }
  }
  async markReady() {
    if (!this.version) return { ok: false as const, reason: 'missing' as const };
    this.version.status = 'needs_review';
    if (['processing', 'needs_review'].includes(this.version.videoStatus)) {
      this.version.videoStatus = 'needs_review';
    }
    this.notify('version_ready');
    return { ok: true as const };
  }
  async markFailed(_: string, error: string) {
    if (!this.version) return { ok: false as const, reason: 'missing' as const };
    this.version.status = 'failed';
    this.version.error = error;
    this.notify('version_failed');
    return { ok: true as const };
  }
}

/** Runs steps like Workflows do: up to `retries` extra attempts, none for NonRetryableStepError; optional result memo (replay). */
class MemoryRunner implements StepRunner {
  readonly names: string[] = [];
  readonly sleeps: { name: string; ms: number }[] = [];
  readonly attempts = new Map<string, number>();
  private readonly failures = new Map<string, number>();
  constructor(
    private readonly memo: Map<string, unknown> | null = null,
    private readonly crashAt: string | null = null,
  ) {}
  failOnce(name: string, times = 1) {
    this.failures.set(name, times);
    return this;
  }
  async do<T>(name: string, fn: () => Promise<T>): Promise<T> {
    if (this.memo?.has(name)) return this.memo.get(name) as T;
    if (name === this.crashAt) throw new Error('worker evicted');
    this.names.push(name);
    for (let attempt = 1; ; attempt++) {
      this.attempts.set(name, attempt);
      try {
        if ((this.failures.get(name) ?? 0) > 0) {
          this.failures.set(name, (this.failures.get(name) ?? 0) - 1);
          throw new Error('transient');
        }
        const result = await fn();
        this.memo?.set(name, result);
        return result;
      } catch (error) {
        if (error instanceof NonRetryableStepError || attempt > 3) throw error;
      }
    }
  }
  async sleep(name: string, ms: number): Promise<void> {
    this.sleeps.push({ name, ms });
  }
}

interface World {
  storage: MemoryStorage;
  media: ScriptedMedia;
  ai: RecordingAi;
  search: MemorySearch;
  store: FakeStore;
  deps: PipelineDeps;
  logs: { event: string; data: Record<string, unknown> }[];
}

function world(
  script: MediaJobStatus[] = [{ state: 'done' }],
  options: ManifestOptions = {},
): World {
  const storage = new MemoryStorage();
  const media = new ScriptedMedia(storage, script, options);
  const ai = new RecordingAi();
  const search = new MemorySearch();
  const store = new FakeStore();
  const logs: World['logs'] = [];
  return {
    storage,
    media,
    ai,
    search,
    store,
    logs,
    deps: {
      clock: { now: () => NOW },
      storage,
      media,
      ai,
      search,
      store,
      log: (event, data) => logs.push({ event, data }),
    },
  };
}

// ------------------------------------------------------------------ tests

describe('runPipeline', () => {
  it('processes a video to needs_review with media, analysis, detections and chunks stored', async () => {
    const w = world();
    const runner = new MemoryRunner();
    await runPipeline(w.deps, VERSION, runner);

    expect(runner.names).toEqual([
      'mark-processing',
      'media-start',
      'media-poll-1',
      'load-media',
      'transcribe-0',
      'analyze',
      'detect',
      'index',
      'ready',
    ]);
    expect(w.store.version).toMatchObject({ status: 'needs_review', videoStatus: 'needs_review' });
    expect(w.store.media).toEqual({
      durationMs: 10_000,
      width: 854,
      height: 480,
      hlsPrefix: `${PREFIX}hls/`,
      posterKey: `${PREFIX}poster.jpg`,
    });
    expect(w.media.started).toEqual([
      {
        jobId: VERSION,
        versionId: VERSION,
        sourceKey: `${PREFIX}source/final.mp4`,
        outputPrefix: PREFIX,
      },
    ]);

    expect(w.store.analysis).toMatchObject({
      summary: 'How ACME Logistics matches invoices.',
      chapters: [{ startMs: 0, title: 'Intro' }],
      languageDetected: 'en',
      suggestions: {
        title: 'Invoice matching',
        serviceLine: 'Data',
        useCases: ['Finance'],
        language: 'en',
      },
    });
    expect(w.store.analysis?.suggestions).not.toHaveProperty('offer');
    expect(w.store.analysis?.transcript).toHaveLength(1);
    expect(w.store.analysis?.ocr.map((o) => o.text)).toEqual([
      'ACME Logistics',
      'Slide 1',
      'Slide 2',
    ]);

    // Customer detection: the known customer (earliest mention is speech; it keeps the keyframe where the name
    // was also seen) and the LLM-only organisation.
    expect(w.store.detections).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          matchedCustomerId: 'cust-acme',
          source: 'speech',
          frameKey: `${PREFIX}frames/0.jpg`,
        }),
        expect.objectContaining({ text: 'Globex', matchedCustomerId: null, source: 'speech' }),
      ]),
    );

    expect(w.store.chunks.map((c) => c.kind)).toEqual([
      'transcript',
      'ocr',
      'ocr',
      'ocr',
      'summary',
    ]);
    expect([...w.search.vectors.keys()].sort()).toEqual(w.store.chunks.map((c) => c.id).sort());
    expect(w.store.chunks.every((c) => c.id.startsWith(`${VERSION}:`))).toBe(true);
    expect(w.store.notifications).toEqual([
      { userId: 'admin-1', kind: 'version_ready', versionId: VERSION },
      { userId: 'admin-2', kind: 'version_ready', versionId: VERSION },
    ]);
  });

  it('gives analyze the duration, at most 4 evenly spaced frames, OCR lines with time and the taxonomy', async () => {
    const w = world([{ state: 'done' }], { frames: 10 });
    await runPipeline(w.deps, VERSION, new MemoryRunner());

    const input = w.ai.analyzed[0];
    expect(input?.durationMs).toBe(10_000);
    expect(input?.frames.map((f) => f.ms)).toEqual([500, 3500, 6500, 9500]);
    expect(input?.frames.every((f) => f.jpeg.byteLength === 2)).toBe(true);
    expect(input?.screenText[0]).toEqual({ ms: 500, text: 'ACME Logistics' });
    expect(input?.transcript).toBe('[00:00] Welcome to the ACME Logistics demo.');
    expect(input?.vocab).toEqual({
      serviceLines: ['Data', 'Cloud'],
      offers: ['Audit'],
      useCases: ['Finance'],
    });
  });

  it('transcribes each audio chunk in its own step, at its offset', async () => {
    const w = world([{ state: 'done' }], { audioChunks: 3 });
    const runner = new MemoryRunner();
    await runPipeline(w.deps, VERSION, runner);

    expect(runner.names.filter((n) => n.startsWith('transcribe-'))).toEqual([
      'transcribe-0',
      'transcribe-1',
      'transcribe-2',
    ]);
    expect(w.ai.transcribed.map((t) => t.startMs)).toEqual([0, 600_000, 1_200_000]);
    expect(w.store.analysis?.transcript.map((s) => s.startMs)).toEqual([0, 600_000, 1_200_000]);
  });

  it('skips transcription for a video without audio and still reaches needs_review', async () => {
    const w = world([{ state: 'done' }], { hasAudio: false, audioChunks: 0 });
    const runner = new MemoryRunner();
    await runPipeline(w.deps, VERSION, runner);

    expect(runner.names.some((n) => n.startsWith('transcribe-'))).toBe(false);
    expect(w.ai.transcribed).toEqual([]);
    expect(w.ai.analyzed[0]?.transcript).toBe('');
    expect(w.store.version?.status).toBe('needs_review');
    expect(w.store.chunks.map((c) => c.kind)).toEqual(['ocr', 'ocr', 'ocr', 'summary']);
  });

  it('is idempotent: running twice leaves the same chunks, detections, vectors and notifications', async () => {
    const w = world();
    await runPipeline(w.deps, VERSION, new MemoryRunner());
    const first = {
      chunks: structuredClone(w.store.chunks),
      detections: structuredClone(w.store.detections),
      vectors: [...w.search.vectors.keys()].sort(),
    };
    // A second run only happens after a failure (the admin reprocess action), never from needs_review.
    if (w.store.version) w.store.version.status = 'failed';
    await runPipeline(w.deps, VERSION, new MemoryRunner());

    expect(w.store.chunks).toEqual(first.chunks);
    expect(w.store.detections).toEqual(first.detections);
    expect([...w.search.vectors.keys()].sort()).toEqual(first.vectors);
    expect(w.store.notifications).toHaveLength(2);
    expect(w.store.writes).toEqual({ detections: 2, chunks: 2 });
  });

  it('prunes the vectors of chunks that no longer exist, and only those of this version', async () => {
    const w = world();
    // A previous run left a transcript window the new transcript no longer has; another version has its own vector.
    w.store.chunks = [
      { id: `${VERSION}:t0`, kind: 'transcript', startMs: 0, endMs: 1, text: 'old' },
      { id: `${VERSION}:t7`, kind: 'transcript', startMs: 7, endMs: 8, text: 'stale' },
    ];
    await w.search.upsert([
      { id: `${VERSION}:t7`, videoId: VIDEO, vector: [1, 1] },
      { id: 'OTHER-VERSION:t0', videoId: VIDEO, vector: [1, 1] },
    ]);
    await runPipeline(w.deps, VERSION, new MemoryRunner());

    const kept = [...w.search.vectors.keys()].sort();
    expect(kept).toEqual([...w.store.chunks.map((c) => c.id), 'OTHER-VERSION:t0'].sort());
    expect(kept).not.toContain(`${VERSION}:t7`);
  });

  it('keeps a published video published while the new version goes to review', async () => {
    const w = world();
    if (w.store.version) w.store.version.videoStatus = 'published';
    await runPipeline(w.deps, VERSION, new MemoryRunner());

    expect(w.store.version).toMatchObject({ status: 'needs_review', videoStatus: 'published' });
  });

  it('retries a failing step and carries on', async () => {
    const w = world();
    const runner = new MemoryRunner().failOnce('transcribe-0', 2);
    await runPipeline(w.deps, VERSION, runner);

    expect(runner.attempts.get('transcribe-0')).toBe(3);
    expect(w.store.version?.status).toBe('needs_review');
  });

  it('resumes after a crash without repeating finished steps', async () => {
    const w = world();
    const memo = new Map<string, unknown>();
    await expect(
      runPipeline(w.deps, VERSION, new MemoryRunner(memo, 'detect')),
    ).rejects.toBeInstanceOf(PipelineError);
    expect(w.store.version?.status).toBe('processing');

    const resumed = new MemoryRunner(memo);
    await runPipeline(w.deps, VERSION, resumed);

    // `index` ran in parallel with `detect` and already completed before the crash, so only `detect` and `ready` rerun.
    expect(resumed.names).toEqual(['detect', 'ready']);
    expect(w.ai.transcribed).toHaveLength(1);
    expect(w.ai.analyzed).toHaveLength(1);
    expect(w.media.started).toHaveLength(1);
    expect(w.store.version?.status).toBe('needs_review');
    expect(w.store.detections.length).toBeGreaterThan(0);
  });
});

describe('media job handling', () => {
  it('uses adaptive fast polling backoff while the job runs without waitForEvent', async () => {
    const w = world([{ state: 'running' }, { state: 'running' }, { state: 'done' }]);
    const runner = new MemoryRunner();
    await runPipeline(w.deps, VERSION, runner);

    expect(runner.names.filter((n) => n.startsWith('media-poll-'))).toEqual([
      'media-poll-1',
      'media-poll-2',
      'media-poll-3',
    ]);
    expect(runner.sleeps).toEqual([
      { name: 'media-wait-1', ms: 2_000 },
      { name: 'media-wait-2', ms: 4_000 },
    ]);
  });

  it('uses waitForEvent when supported so completion callbacks wake the pipeline without sleeping', async () => {
    const w = world([{ state: 'running' }, { state: 'done' }]);
    const runner = new MemoryRunner();
    const waits: { name: string; type: string; timeoutMs: number }[] = [];
    const stepRunner: StepRunner = {
      do: (name, fn) => runner.do(name, fn),
      sleep: (name, ms) => runner.sleep(name, ms),
      waitForEvent: async <T = unknown>(
        name: string,
        opts: { type: string; timeoutMs: number },
      ) => {
        waits.push({ name, ...opts });
        return { state: 'done' } as T;
      },
    };
    await runPipeline({ ...w.deps, runId: 'run-123' }, VERSION, stepRunner);

    expect(w.media.started[0]).toMatchObject({ runId: 'run-123' });
    expect(waits).toEqual([{ name: 'media-wait-1', type: 'media-done', timeoutMs: 30_000 }]);
    expect(runner.sleeps).toEqual([]);
    expect(w.store.version?.status).toBe('needs_review');
  });

  it('treats a waitForEvent timeout as a missed callback and keeps polling', async () => {
    const w = world([{ state: 'running' }, { state: 'running' }, { state: 'done' }]);
    const runner = new MemoryRunner();
    const waits: { name: string; timeoutMs: number }[] = [];
    const stepRunner: StepRunner = {
      do: (name, fn) => runner.do(name, fn),
      sleep: (name, ms) => runner.sleep(name, ms),
      waitForEvent: async (name, opts) => {
        waits.push({ name, timeoutMs: opts.timeoutMs });
        return null;
      },
    };
    await runPipeline({ ...w.deps, runId: 'run-late' }, VERSION, stepRunner);

    expect(waits).toEqual([
      { name: 'media-wait-1', timeoutMs: MEDIA_EVENT_WAIT_MS },
      { name: 'media-wait-2', timeoutMs: MEDIA_EVENT_WAIT_MS },
    ]);
    expect(runner.sleeps).toEqual([]);
    expect(w.store.version?.status).toBe('needs_review');
  });

  it('fails the version when the media job fails, without leaking the container error', async () => {
    const w = world([
      { state: 'running' },
      { state: 'failed', phase: 'transcode', error: 'ffmpeg /secret/path exploded' },
    ]);
    const error = await runPipeline(w.deps, VERSION, new MemoryRunner()).catch((e: unknown) => e);

    expect(error).toBeInstanceOf(PipelineError);
    expect((error as Error).message).toBe('Media processing failed during transcode');
    await failPipeline(w.deps, VERSION, error);

    expect(w.store.version).toMatchObject({
      status: 'failed',
      error: 'Media processing failed during transcode',
    });
    expect(w.store.notifications.map((n) => n.kind)).toEqual(['version_failed', 'version_failed']);
    expect(w.ai.analyzed).toEqual([]);
  });

  it('restarts a lost job once, then completes', async () => {
    const w = world([{ state: 'unknown' }, { state: 'running' }, { state: 'done' }]);
    const runner = new MemoryRunner();
    await runPipeline(w.deps, VERSION, runner);

    expect(runner.names.slice(0, 6)).toEqual([
      'mark-processing',
      'media-start',
      'media-poll-1',
      'media-restart',
      'media-poll-2',
      'media-poll-3',
    ]);
    expect(w.media.started).toHaveLength(2);
    expect(w.media.started[1]).toEqual(w.media.started[0]);
    expect(w.store.version?.status).toBe('needs_review');
  });

  it('fails when the job is lost a second time', async () => {
    const w = world([{ state: 'unknown' }, { state: 'running' }, { state: 'unknown' }]);
    const error = await runPipeline(w.deps, VERSION, new MemoryRunner()).catch((e: unknown) => e);

    expect(error).toBeInstanceOf(PipelineError);
    expect((error as Error).message).toBe('Media processing was lost twice');
    expect(w.media.started).toHaveLength(2);
  });

  it('gives up after 90 minutes of polling', async () => {
    const w = world([{ state: 'running' }]);
    const runner = new MemoryRunner();
    const error = await runPipeline(w.deps, VERSION, runner).catch((e: unknown) => e);

    expect((error as Error).message).toBe('Media processing timed out');
    const totalSlept = runner.sleeps.reduce((sum, s) => sum + s.ms, 0);
    expect(totalSlept).toBeLessThanOrEqual(MEDIA_MAX_WAIT_MS);
    expect(totalSlept + MEDIA_POLL_INTERVAL_MS).toBeGreaterThan(MEDIA_MAX_WAIT_MS);
    expect(w.media.polls).toBe(runner.sleeps.length + 1);
  });
});

const STEP_TOKEN = 'tok_synthetic_7f3a9c';
const STEP_EMAIL = 'ada.synthetic@example.com';

class StepBoom extends Error {
  override readonly name = 'StepBoom';
}

/** Logs, the version row the UI reads, and the message shown for the failure. */
function leaked(w: World, error: unknown): string {
  const cause = error instanceof Error ? (error as { cause?: unknown }).cause : undefined;
  const causeText =
    cause instanceof Error
      ? `${cause.name}: ${cause.message}`
      : typeof cause === 'string'
        ? cause
        : '';
  const message = error instanceof Error ? error.message : '';
  return JSON.stringify({ logs: w.logs, version: w.store.version, message, causeText });
}

describe('failures', () => {
  it('logs the error class and step, never a token or an email', async () => {
    const w = world();
    w.ai.failAnalyze = new StepBoom(`model refused ${STEP_TOKEN} for ${STEP_EMAIL}`);
    const error = await runPipeline(w.deps, VERSION, new MemoryRunner()).catch((e: unknown) => e);

    expect(error).toBeInstanceOf(PipelineError);
    expect((error as Error).message).toBe('Processing failed in step analyze');
    expect((error as { cause?: unknown }).cause).toBeUndefined();
    expect(w.logs).toEqual([
      {
        event: 'pipeline.step_failed',
        data: { versionId: VERSION, step: 'analyze', error: 'StepBoom' },
      },
    ]);
    await failPipeline(w.deps, VERSION, error);
    expect(w.store.version).toMatchObject({
      status: 'failed',
      error: 'Processing failed in step analyze',
    });
    const text = leaked(w, error);
    expect(text).not.toContain(STEP_TOKEN);
    expect(text).not.toContain(STEP_EMAIL);
  });

  it('logs a stable class when a step throws a string that carries a token and an email', async () => {
    const w = world();
    w.ai.analyze = async () => {
      throw `refused ${STEP_TOKEN} for ${STEP_EMAIL}`;
    };
    const error = await runPipeline(w.deps, VERSION, new MemoryRunner()).catch((e: unknown) => e);

    expect((error as Error).message).toBe('Processing failed in step analyze');
    expect((error as { cause?: unknown }).cause).toBeUndefined();
    expect(w.logs).toEqual([
      {
        event: 'pipeline.step_failed',
        data: { versionId: VERSION, step: 'analyze', error: 'Error' },
      },
    ]);
    await failPipeline(w.deps, VERSION, error);
    expect(w.store.version).toMatchObject({
      status: 'failed',
      error: 'Processing failed in step analyze',
    });
    const text = leaked(w, error);
    expect(text).not.toContain(STEP_TOKEN);
    expect(text).not.toContain(STEP_EMAIL);
  });

  it('does not log an error name that is not a class token', async () => {
    const w = world();
    const leakedName = new Error('ignored');
    leakedName.name = `Error ${STEP_TOKEN} ${STEP_EMAIL}`;
    w.ai.failAnalyze = leakedName;
    const error = await runPipeline(w.deps, VERSION, new MemoryRunner()).catch((e: unknown) => e);

    expect(w.logs).toEqual([
      {
        event: 'pipeline.step_failed',
        data: { versionId: VERSION, step: 'analyze', error: 'Error' },
      },
    ]);
    await failPipeline(w.deps, VERSION, error);
    const text = leaked(w, error);
    expect(text).not.toContain(STEP_TOKEN);
    expect(text).not.toContain(STEP_EMAIL);
  });

  it('does not retry a missing version or invalid media output', async () => {
    const missing = world();
    missing.store.version = null;
    const r1 = new MemoryRunner();
    await expect(runPipeline(missing.deps, VERSION, r1)).rejects.toThrow('step mark-processing');
    expect(r1.attempts.get('mark-processing')).toBe(1);

    const invalid = world();
    const r2 = new MemoryRunner();
    invalid.media.start = async () => {
      invalid.storage.objects.set(
        `${PREFIX}analysis/media.json`,
        new TextEncoder().encode('{"nope":1}'),
      );
    };
    await expect(runPipeline(invalid.deps, VERSION, r2)).rejects.toThrow('step load-media');
    expect(r2.attempts.get('load-media')).toBe(1);
  });

  it('refuses to restart a version that is not processing or failed, without touching it', async () => {
    for (const status of ['needs_review', 'ready', 'uploading']) {
      const w = world();
      if (w.store.version) w.store.version.status = status;
      const r = new MemoryRunner();
      await expect(runPipeline(w.deps, VERSION, r)).rejects.toThrow('step mark-processing');
      expect(r.attempts.get('mark-processing')).toBe(1);
      expect(w.store.version?.status).toBe(status);
      expect(w.media.started).toHaveLength(0);
    }
    for (const status of ['processing', 'failed']) {
      const w = world();
      if (w.store.version) w.store.version.status = status;
      await runPipeline(w.deps, VERSION, new MemoryRunner());
      expect(w.store.version?.status).toBe('needs_review');
    }
  });

  it('failPipeline uses a generic message for an unexpected error and is safe to repeat', async () => {
    const w = world();
    await failPipeline(w.deps, VERSION, new Error('boom'));
    await failPipeline(w.deps, VERSION, new Error('boom'));

    expect(w.store.version).toMatchObject({ status: 'failed', error: 'Processing failed' });
    expect(w.store.notifications).toHaveLength(2);
  });

  it('runs the System One decision model to calibrate triage, taxonomy, and customer confidences', async () => {
    const w = world();
    const requests: unknown[] = [];
    w.deps.decision = {
      async decide(req) {
        requests.push(req);
        if ('contains_customer_identity' in req.questions) {
          return {
            model: '@cf/cloudflare/clef-flash',
            answers: {
              contains_customer_identity: { type: 'noul', noul: 0.94 },
              review_risk: {
                type: 'score',
                score: 1.85,
                confidence: 0.9,
                legend: { '0': 'clean', '1': 'check', '2': 'sensitive' },
                probabilities: { '0': 0.05, '1': 0.05, '2': 0.9 },
              },
              service_line: {
                type: 'choice',
                choice: 'Cloud',
                confidence: 0.81,
                probabilities: { Data: 0.1, Cloud: 0.85, __none__: 0.05 },
              },
              offer: {
                type: 'choice',
                choice: 'Audit',
                confidence: 0.77,
                probabilities: { Audit: 0.82, __none__: 0.18 },
              },
            },
          };
        }
        return {
          model: '@cf/cloudflare/clef-flash',
          answers: {
            org_0: { type: 'noul', noul: 0.96 },
            org_1: { type: 'noul', noul: 0.62 },
          },
        };
      },
    };

    await runPipeline(w.deps, VERSION, new MemoryRunner());

    expect(requests).toHaveLength(2);
    expect(w.store.analysis?.suggestions).toMatchObject({
      serviceLine: 'Cloud',
      offer: 'Audit',
      triage: {
        model: '@cf/cloudflare/clef-flash',
        containsCustomerProbability: 0.94,
        reviewRisk: 1.85,
        reviewRiskLabel: 'sensitive',
        serviceLineConfidence: 0.81,
        offerConfidence: 0.77,
      },
    });
    const globex = w.store.detections.find((d) => d.text === 'Globex');
    expect(globex).toMatchObject({ matchedCustomerId: null, confidence: 0.62 });
    expect(w.store.version?.status).toBe('needs_review');
  });

  it('fails softly when the decision model throws, preserving generative analysis and logging safely', async () => {
    const w = world();
    w.deps.decision = {
      async decide() {
        throw new TypeError(`secret-token-should-never-log`);
      },
    };

    await runPipeline(w.deps, VERSION, new MemoryRunner());

    expect(w.store.version?.status).toBe('needs_review');
    expect(w.store.analysis?.suggestions.serviceLine).toBe('Data');
    expect(w.store.analysis?.suggestions.triage).toBeUndefined();
    expect(w.logs).toEqual([
      {
        event: 'pipeline.decision_skipped',
        data: { versionId: VERSION, stage: 'triage', error: 'TypeError' },
      },
      {
        event: 'pipeline.decision_skipped',
        data: { versionId: VERSION, stage: 'organizations', error: 'TypeError' },
      },
    ]);
    expect(JSON.stringify(w.logs)).not.toContain('secret-token-should-never-log');
  });

  it('attaches short MP4 clip or MP3 audio chunks for Clef-omni and merges Clairic span-grounded orgs', async () => {
    const w = world();
    // Make source video available as a short MP4 (durationMs = 10s <= 60s) via head() + get().
    const sourceKey = `${PREFIX}source/final.mp4`;
    const fakeMp4 = new Uint8Array([0, 0, 0, 24, 102, 116, 121, 112]);
    w.storage.objects.set(sourceKey, fakeMp4);
    w.storage.head = async (key: string) =>
      key === sourceKey
        ? { size: fakeMp4.byteLength, contentType: 'video/mp4', etag: 'mp4' }
        : null;

    const decisionCalls: Parameters<NonNullable<PipelineDeps['decision']>['decide']>[0][] = [];
    w.deps.decision = {
      async decide(req) {
        decisionCalls.push(req);
        if ('contains_customer_identity' in req.questions) {
          return {
            model: '@cf/cloudflare/clef-omni',
            answers: { contains_customer_identity: { type: 'noul', noul: 0.91 } },
          };
        }
        // Stage 2 scores ACME Logistics (0), Globex (1), AND Clairic-added Initech (2).
        return {
          model: '@cf/cloudflare/clef-flash',
          answers: {
            org_0: { type: 'noul', noul: 0.95 },
            org_1: { type: 'noul', noul: 0.6 },
            org_2: { type: 'noul', noul: 0.87 },
          },
        };
      },
    };
    w.deps.extraction = {
      async extract(req) {
        const idx = req.state.indexOf('Slide 1');
        return {
          model: 'clairic-27b',
          answers: {
            mentioned_organizations: {
              type: 'list',
              value: ['Initech Corp'],
              spans: [[idx, idx + 7]],
              confidence: 0.96,
            },
          },
        };
      },
    };

    await runPipeline(w.deps, VERSION, new MemoryRunner());

    expect(decisionCalls).toHaveLength(2);
    expect(decisionCalls[0]?.videos).toHaveLength(1);
    expect(decisionCalls[0]?.videos?.[0]?.mimeType).toBe('video/mp4');
    expect(decisionCalls[0]?.audio).toBeUndefined();
    expect(decisionCalls[1]?.videos).toBeUndefined();
    expect(w.store.analysis?.suggestions.triage?.model).toBe('@cf/cloudflare/clef-omni');
    const initech = w.store.detections.find((d) => d.text === 'Initech Corp');
    expect(initech).toMatchObject({
      matchedCustomerId: null,
      source: 'screen',
      startMs: 1000,
      confidence: 0.87,
    });
  });

  it('falls back to MP3 audio chunks for Clef-omni when source video is absent and skips Clairic softly on error', async () => {
    const w = world();
    const triageReqs: Parameters<NonNullable<PipelineDeps['decision']>['decide']>[0][] = [];
    // Keep audio chunk duration <= 300s (production media service uses 180s).
    w.media.start = async () => {
      const audioKey = `${PREFIX}analysis/audio/0.mp3`;
      const frameKey = `${PREFIX}frames/0.jpg`;
      w.storage.objects.set(audioKey, new Uint8Array([0xff, 0xfb, 0x90, 0x00]));
      w.storage.objects.set(frameKey, new Uint8Array([9, 9]));
      w.storage.objects.set(
        `${PREFIX}analysis/media.json`,
        new TextEncoder().encode(
          JSON.stringify({
            durationMs: 120_000,
            width: 854,
            height: 480,
            hasAudio: true,
            renditions: [],
            posterKey: `${PREFIX}poster.jpg`,
            audioChunks: [{ key: audioKey, startMs: 0, endMs: 120_000 }],
            frames: [{ key: frameKey, ms: 500, ocr: [{ text: 'ACME Logistics', conf: 0.99 }] }],
          }),
        ),
      );
    };
    w.deps.decision = {
      async decide(req) {
        if ('contains_customer_identity' in req.questions) triageReqs.push(req);
        return {
          model: '@cf/cloudflare/clef-omni',
          answers: { contains_customer_identity: { type: 'noul', noul: 0.88 } },
        };
      },
    };
    w.deps.extraction = {
      async extract() {
        throw new RangeError('clairic-preview-secret-detail');
      },
    };

    await runPipeline(w.deps, VERSION, new MemoryRunner());

    expect(triageReqs).toHaveLength(1);
    expect(triageReqs[0]?.videos).toBeUndefined();
    expect(triageReqs[0]?.audio).toHaveLength(1);
    expect(triageReqs[0]?.audio?.[0]?.mimeType).toBe('audio/mpeg');
    expect(w.store.version?.status).toBe('needs_review');
    expect(w.logs).toEqual([
      {
        event: 'pipeline.extraction_skipped',
        data: { versionId: VERSION, error: 'RangeError' },
      },
    ]);
    expect(JSON.stringify(w.logs)).not.toContain('clairic-preview-secret-detail');
  });
});
