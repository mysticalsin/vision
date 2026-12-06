import {
  applyVideoDecisions,
  buildDecisionState,
  buildOrgCustomerQuestions,
  buildVideoTriageQuestions,
  DECISION_MAX_AUDIO_BYTES,
  DECISION_MAX_AUDIO_CLIPS,
  DECISION_MAX_AUDIO_DURATION_MS,
  DECISION_MAX_COMBINED_MEDIA_BYTES,
  DECISION_MAX_VIDEO_BYTES,
  DECISION_MAX_VIDEO_DURATION_MS,
  type DecisionAudioMime,
  type DecisionMediaClip,
  type DecisionModel,
  type DecisionRequest,
  type DecisionResponse,
  type DecisionVideoMime,
} from './ai/decision.js';
import {
  buildOrgExtractionFields,
  mergeExtractedOrganizations,
  type ExtractionModel,
  type ExtractionResponse,
} from './ai/extraction.js';
import type { TranscriptSegment } from './ai/types.js';
import { formatMs } from './ai/prompts.js';
import { detectCustomers } from './detection/detect.js';
import { buildChunks, EMBED_BATCH, visibleLine, visibleScreenText } from './indexing.js';
import { mediaManifestSchema, type MediaManifest } from './media-manifest.js';
import type {
  Ai,
  Clock,
  MediaJobs,
  NewDetection,
  OcrLine,
  PipelineStore,
  SearchIndex,
  Storage,
} from './ports.js';
import { analysisKey } from './storage-keys.js';
import { readObjectBytes, toArrayBuffer } from './storage-read.js';
import { applyTransition } from './state-machine.js';
import {
  initialMediaPoll,
  mediaEventFromStatus,
  transitionMediaPoll,
  type MediaProviderFlag,
} from './media-poll.js';
import { loadVersionProcessing, transitionVersionProcessing } from './version-status.js';

/**
 * Runs durable steps. The Cloudflare adapter maps `do` to `step.do` (retries, backoff, timeout) and `sleep` to
 * `step.sleep`; tests use an in-memory runner. A step's result must be JSON-serialisable and small (about 100 KB
 * at most): persist big data (transcript, OCR) to the store inside the step and return a summary.
 */
export interface StepRunner {
  do<T>(name: string, fn: () => Promise<T>): Promise<T>;
  sleep(name: string, ms: number): Promise<void>;
  /**
   * Optional event wait (Cloudflare Workflows `step.waitForEvent`). Resolves with the event payload
   * as soon as the container posts its completion callback, or `null` when `timeoutMs` elapses.
   */
  waitForEvent?<T = unknown>(
    name: string,
    opts: { type: string; timeoutMs: number },
  ): Promise<T | null>;
}

export interface PipelineDeps {
  clock: Clock;
  storage: Storage;
  media: MediaJobs;
  ai: Ai;
  /** Optional System One decision model (Clef-omni / Clef-flash / Kev) for calibrated triage, taxonomy, and org scoring. */
  decision?: DecisionModel;
  /** Optional System One extraction model (Cloudflare Clairic) for span-grounded candidate organisation recall. */
  extraction?: ExtractionModel;
  search: SearchIndex;
  store: PipelineStore;
  /**
   * `fake` copies a fixture and is done at once. `container` is the default used when a caller
   * does not say: unknown then means the container was lost and may be restarted once.
   */
  mediaProvider?: MediaProviderFlag;
  /** Server-side diagnostics only; never shown to users. */
  log?: (event: string, data: Record<string, unknown>) => void;
  /**
   * Workflow instance id of this run. Ready and failure writes carry it so a late step from an
   * older instance cannot finish a version a newer run has claimed.
   */
  runId?: string;
}

/** A failure the pipeline recognises. Its message is short, non-sensitive and safe to show to admins. */
export class PipelineError extends Error {
  override readonly name = 'PipelineError';
  /** Safe error class token from the failing step, when known. Never a raw error message. */
  readonly errorClass?: string;

  constructor(message: string, errorClass?: string) {
    super(message);
    if (errorClass !== undefined) this.errorClass = errorClass;
  }
}

/** Thrown inside a step when retrying cannot help (bad input, invalid media output): the runner does not retry it. */
export class NonRetryableStepError extends Error {
  override readonly name = 'NonRetryableStepError';
}

/** Upper bound on polling intervals; short clips wake up fast via adaptive backoff or completion callbacks. */
export const MEDIA_POLL_INTERVAL_MS = 20_000;
export const MEDIA_POLL_SCHEDULE_MS = [
  2_000,
  4_000,
  8_000,
  15_000,
  MEDIA_POLL_INTERVAL_MS,
] as const;
export const MEDIA_EVENT_WAIT_MS = 30_000;
export const MEDIA_MAX_WAIT_MS = 90 * 60_000;
export const MAX_ANALYSIS_FRAMES = 4;
export const TRANSCRIBE_CONCURRENCY = 4;

/** Adaptive poll backoff for attempt `n` (1-based): 2 s, 4 s, 8 s, 15 s, then 20 s. */
export function mediaPollDelayMs(attempt: number): number {
  const index = Math.min(Math.max(0, attempt - 1), MEDIA_POLL_SCHEDULE_MS.length - 1);
  return MEDIA_POLL_SCHEDULE_MS[index] ?? MEDIA_POLL_INTERVAL_MS;
}

const outputPrefixOf = (videoId: string, versionId: string) =>
  `videos/${videoId}/versions/${versionId}/`;
const transcriptChunkKey = (prefix: string, n: number) => `${prefix}analysis/transcript/${n}.json`;

/** `count` indexes spread evenly over `total` items, first and last included (when count > 1). */
export function evenlySpaced(total: number, count: number): number[] {
  const k = Math.min(total, count);
  if (k <= 0) return [];
  if (k === 1) return [0];
  return Array.from({ length: k }, (_, i) => Math.round((i * (total - 1)) / (k - 1)));
}

/**
 * A class token. Anything else could be a message, and a message can carry a document, a URL or an address.
 */
const ERROR_CLASS = /^[A-Za-z_$][A-Za-z0-9_$]*$/;

function stepErrorClass(error: unknown): string {
  const name = error instanceof Error ? error.name : '';
  return ERROR_CLASS.test(name) ? name : 'Error';
}

/**
 * The whole processing orchestration for one video version: media job, transcription, analysis, customer
 * detection, indexing, hand-over to review. Every step is idempotent (re-running it leaves the same rows),
 * so the runner may retry any step and a restarted workflow may repeat finished ones.
 * Throws PipelineError (never a raw error) when the pipeline cannot finish; the caller then runs `failPipeline`.
 * The log line names the step and the error class. It does not keep the message.
 */
export async function runPipeline(
  deps: PipelineDeps,
  versionId: string,
  runner: StepRunner,
): Promise<void> {
  let current = 'start';
  const step: StepRunner = {
    do: async (name, fn) => {
      current = name;
      try {
        return await runner.do(name, fn);
      } catch (error) {
        current = name;
        throw error;
      }
    },
    sleep: async (name, ms) => {
      current = name;
      try {
        return await runner.sleep(name, ms);
      } catch (error) {
        current = name;
        throw error;
      }
    },
    ...(runner.waitForEvent
      ? {
          waitForEvent: async <T = unknown>(
            name: string,
            opts: { type: string; timeoutMs: number },
          ) => {
            current = name;
            try {
              return await runner.waitForEvent!<T>(name, opts);
            } catch (error) {
              current = name;
              throw error;
            }
          },
        }
      : {}),
  };
  try {
    await runSteps(deps, versionId, step);
  } catch (error) {
    if (error instanceof PipelineError) throw error;
    const errorClass = stepErrorClass(error);
    deps.log?.('pipeline.step_failed', {
      versionId,
      step: current,
      error: errorClass,
    });
    // The message stays off this error. The workflow rethrows it, and a cause would keep the raw text.
    throw new PipelineError(`Processing failed in step ${current}`, errorClass);
  }
}

async function runSteps(deps: PipelineDeps, versionId: string, step: StepRunner): Promise<void> {
  const { store, media, storage } = deps;

  const version = await step.do('mark-processing', async () => {
    const found = await store.getVersion(versionId);
    if (!found) throw new NonRetryableStepError('Video version not found');
    if (!found.sourceKey) throw new NonRetryableStepError('Video version has no uploaded source');
    const starting = transitionVersionProcessing(loadVersionProcessing(found.status), {
      type: 'startProcessing',
    });
    if (!starting.ok) {
      applyTransition(loadVersionProcessing(found.status), starting, deps.log);
      throw new NonRetryableStepError('Video version is not waiting to be processed');
    }
    const started = await store.markProcessing(versionId, deps.runId);
    if (!started.ok) {
      throw new NonRetryableStepError('Video version is not waiting to be processed');
    }
    return { videoId: found.videoId, sourceKey: found.sourceKey };
  });
  const { videoId } = version;
  const outputPrefix = outputPrefixOf(videoId, versionId);
  const job = {
    jobId: versionId,
    versionId,
    sourceKey: version.sourceKey,
    outputPrefix,
    ...(deps.runId !== undefined ? { runId: deps.runId } : {}),
  };

  await step.do('media-start', () => media.start(job));

  // Wait for the container to finish. When Workflows `waitForEvent` is available, the container's
  // completion callback wakes this step in milliseconds; otherwise adaptive backoff polls status.
  // A lost container (`unknown`) is restarted once: finished phases are checkpointed in storage.
  let poll = initialMediaPoll();
  const provider = deps.mediaProvider ?? 'container';
  let waitedMs = 0;
  for (let n = 1; ; n++) {
    const status = await step.do(`media-poll-${n}`, () => media.status(job.jobId));
    const event = mediaEventFromStatus(status);
    const result = event
      ? transitionMediaPoll(poll, event, { provider })
      : {
          ok: false as const,
          machine: 'media-poll',
          from: poll.status,
          event: 'status',
          reason: 'unrecognised media status',
        };
    const applied = applyTransition(poll, result, deps.log);
    if (!result.ok) throw new PipelineError('Media processing failed');
    for (const effect of applied.effects) {
      if (effect === 'restart') await step.do('media-restart', () => media.start(job));
    }
    poll = applied.state;
    if (poll.status === 'done') break;
    if (poll.status === 'failed') {
      throw new PipelineError(poll.message ?? 'Media processing failed');
    }
    const nextWaitMs = step.waitForEvent ? MEDIA_EVENT_WAIT_MS : mediaPollDelayMs(n);
    if (waitedMs + nextWaitMs > MEDIA_MAX_WAIT_MS) {
      const expired = transitionMediaPoll(poll, { type: 'timeExpired' }, { provider });
      const timed = applyTransition(poll, expired, deps.log);
      throw new PipelineError(
        timed.state.status === 'failed'
          ? (timed.state.message ?? 'Media processing timed out')
          : 'Media processing timed out',
      );
    }
    if (step.waitForEvent) {
      await step.waitForEvent(`media-wait-${n}`, { type: 'media-done', timeoutMs: nextWaitMs });
    } else {
      await step.sleep(`media-wait-${n}`, nextWaitMs);
    }
    waitedMs += nextWaitMs;
  }

  const loaded = await step.do('load-media', async () => {
    const manifest = await readManifest(storage, analysisKey(videoId, versionId));
    await store.saveMedia(versionId, {
      durationMs: manifest.durationMs,
      width: manifest.width,
      height: manifest.height,
      hlsPrefix: `${outputPrefix}hls/`,
      posterKey: manifest.posterKey ?? null,
    });
    return {
      durationMs: manifest.durationMs,
      audioChunks: manifest.hasAudio ? manifest.audioChunks : [],
    };
  });

  // Transcribe audio chunks in bounded parallel batches so multi-chunk videos do not pay serial AI RTT.
  const chunkLanguages: string[] = [];
  for (let start = 0; start < loaded.audioChunks.length; start += TRANSCRIBE_CONCURRENCY) {
    const batch = loaded.audioChunks.slice(start, start + TRANSCRIBE_CONCURRENCY);
    const results = await Promise.all(
      batch.map((chunk, offset) => {
        const i = start + offset;
        return step.do(`transcribe-${i}`, async () => {
          const audio = await readObjectBytes(storage, chunk.key);
          if (!audio) throw new Error('Audio chunk is missing from storage');
          const transcription = await deps.ai.transcribe(toArrayBuffer(audio), chunk.startMs);
          await storage.put(transcriptChunkKey(outputPrefix, i), JSON.stringify(transcription), {
            contentType: 'application/json',
          });
          return { language: transcription.language, segments: transcription.segments.length };
        });
      }),
    );
    for (const r of results) chunkLanguages.push(r.language);
  }

  const analysis = await step.do('analyze', async () => {
    const [manifest, chunkPayloads, vocab] = await Promise.all([
      readManifest(storage, analysisKey(videoId, versionId)),
      Promise.all(
        Array.from(loaded.audioChunks.keys(), async (i) => {
          const bytes = await readObjectBytes(storage, transcriptChunkKey(outputPrefix, i));
          if (!bytes) throw new Error('Transcript chunk is missing from storage');
          return JSON.parse(new TextDecoder().decode(bytes)) as { segments: TranscriptSegment[] };
        }),
      ),
      store.loadVocab(),
    ]);
    const segments: TranscriptSegment[] = [];
    for (const parsed of chunkPayloads) {
      segments.push(
        ...parsed.segments.map((segment) => ({ ...segment, text: visibleLine(segment.text) })),
      );
    }
    segments.sort((a, b) => a.startMs - b.startMs);

    const ocr: OcrLine[] = manifest.frames.flatMap((frame) =>
      frame.ocr.flatMap((line) => {
        const text = visibleScreenText(line.text);
        if (text === '') return [];
        return [
          {
            atMs: frame.ms,
            text,
            frameKey: frame.key,
            ...(line.conf === undefined ? {} : { confidence: line.conf }),
          },
        ];
      }),
    );

    const pickedFrames = evenlySpaced(manifest.frames.length, MAX_ANALYSIS_FRAMES)
      .map((idx) => manifest.frames[idx])
      .filter((frame): frame is NonNullable<typeof frame> => frame !== undefined);
    const frameBytes = await Promise.all(
      pickedFrames.map(async (frame) => ({
        ms: frame.ms,
        bytes: await readObjectBytes(storage, frame.key),
      })),
    );
    const frames: { ms: number; jpeg: ArrayBuffer }[] = frameBytes.flatMap((entry) =>
      entry.bytes ? [{ ms: entry.ms, jpeg: toArrayBuffer(entry.bytes) }] : [],
    );

    const transcriptText = segments.map((s) => `[${formatMs(s.startMs)}] ${s.text}`).join('\n');
    const screenText = ocr.map((line) => ({ ms: line.atMs, text: line.text }));
    const triagePlan = buildVideoTriageQuestions(vocab);
    const decisionState = buildDecisionState(transcriptText, screenText);

    const runDecision = async (
      stage: 'triage' | 'organizations',
      request: DecisionRequest,
    ): Promise<DecisionResponse | null> => {
      if (!deps.decision) return null;
      try {
        return await deps.decision.decide(request);
      } catch (err) {
        deps.log?.('pipeline.decision_skipped', {
          versionId,
          stage,
          error: stepErrorClass(err),
        });
        return null;
      }
    };

    const runExtraction = async (): Promise<ExtractionResponse | null> => {
      if (!deps.extraction) return null;
      try {
        return await deps.extraction.extract({
          state: decisionState,
          fields: buildOrgExtractionFields(),
          images: frames.map((f) => f.jpeg),
        });
      } catch (err) {
        deps.log?.('pipeline.extraction_skipped', {
          versionId,
          error: stepErrorClass(err),
        });
        return null;
      }
    };

    const [baseResult, triageResponse, extractionResponse] = await Promise.all([
      deps.ai.analyze({
        transcript: transcriptText,
        screenText,
        frames,
        vocab,
        durationMs: manifest.durationMs,
      }),
      deps.decision
        ? loadDecisionMedia(storage, version.sourceKey, manifest).then((mediaClips) =>
            runDecision('triage', {
              state: decisionState,
              questions: triagePlan.questions,
              images: frames.map((f) => f.jpeg),
              ...mediaClips,
            }),
          )
        : Promise.resolve(null),
      runExtraction(),
    ]);

    const enrichedBase = {
      ...baseResult,
      organizations: mergeExtractedOrganizations(
        baseResult.organizations,
        decisionState,
        extractionResponse,
      ),
    };

    const orgPlan =
      deps.decision && enrichedBase.organizations.length > 0
        ? buildOrgCustomerQuestions(enrichedBase.organizations)
        : null;
    const orgResponse =
      orgPlan && Object.keys(orgPlan.questions).length > 0
        ? await runDecision('organizations', {
            state: decisionState,
            questions: orgPlan.questions,
            images: frames.map((f) => f.jpeg),
          })
        : null;

    const result = applyVideoDecisions(
      enrichedBase,
      vocab,
      triagePlan,
      triageResponse,
      orgPlan,
      orgResponse,
    );

    await store.saveAnalysis(
      versionId,
      {
        transcript: segments,
        ocr,
        summary: result.summary,
        chapters: result.chapters,
        suggestions: {
          title: result.title,
          description: result.summary,
          ...(result.serviceLine ? { serviceLine: result.serviceLine } : {}),
          ...(result.offer ? { offer: result.offer } : {}),
          useCases: result.useCases,
          language: result.language,
          ...(result.triage ? { triage: result.triage } : {}),
        },
        languageDetected: languageOf(chunkLanguages, result.language),
      },
      deps.clock.now(),
    );
    return { organizations: result.organizations };
  });

  // Customer detection and vector indexing read the same saved analysis and write disjoint tables.
  await Promise.all([
    step.do('detect', async () => {
      const [stored, customerList, ignored] = await Promise.all([
        store.getAnalysis(versionId),
        store.loadCustomers(),
        store.loadIgnored(),
      ]);
      if (!stored) throw new Error('Analysis was not saved');
      const llmSource = new Map<string, 'speech' | 'screen'>();
      for (const org of analysis.organizations) llmSource.set(org.name, org.source);
      const found = detectCustomers({
        transcript: stored.transcript,
        screen: stored.ocr.map((o) => ({ ms: o.atMs, text: o.text, frameKey: o.frameKey })),
        llmOrgs: analysis.organizations,
        customers: customerList,
        ignored,
      });
      const rows: NewDetection[] = found.map((d) => ({
        text: d.text,
        normalized: d.normalized,
        matchedCustomerId: d.matchedCustomerId,
        source: d.source === 'llm' ? (llmSource.get(d.text) ?? 'speech') : d.source,
        startMs: d.ms,
        frameKey: d.frameKey,
        confidence: d.confidence,
      }));
      await store.replaceDetections({ id: versionId, videoId }, rows);
      return { detections: rows.length };
    }),
    step.do('index', async () => {
      const stored = await store.getAnalysis(versionId);
      if (!stored) throw new Error('Analysis was not saved');
      const chunks = buildChunks(versionId, stored);
      // Read before replacing: the rows are the only record of which vectors this version already has.
      const previousIds = await store.chunkIds(versionId);
      await store.replaceChunks({ id: versionId, videoId }, chunks);
      // Vector ids are the chunk ids, so a re-run overwrites its own vectors.
      for (let i = 0; i < chunks.length; i += EMBED_BATCH) {
        const batch = chunks.slice(i, i + EMBED_BATCH);
        const vectors = await deps.ai.embed(batch.map((c) => c.text));
        if (vectors.length !== batch.length)
          throw new Error('Embedding count does not match chunk count');
        await deps.search.upsert(
          batch.map((c, j) => ({ id: c.id, videoId, vector: vectors[j] ?? [] })),
        );
      }
      // Chunks that stopped existing (a shorter transcript on re-run) must not keep answering searches. Only ids of
      // this version are removed, never the published version's vectors.
      const current = new Set(chunks.map((c) => c.id));
      const stale = previousIds.filter((id) => !current.has(id));
      if (stale.length > 0) await deps.search.deleteByIds(stale);
      return { chunks: chunks.length };
    }),
  ]);

  await step.do('ready', async () => {
    const written = await store.markReady(versionId, deps.clock.now(), deps.runId);
    if (!written.ok) {
      throw new NonRetryableStepError('Video version is not waiting to be processed');
    }
  });
}

/** Marks the version failed (short, non-sensitive message) and notifies admins. Safe to run more than once. */
export async function failPipeline(
  deps: Pick<PipelineDeps, 'clock' | 'store' | 'runId'>,
  versionId: string,
  error: unknown,
): Promise<void> {
  const message = error instanceof PipelineError ? error.message : 'Processing failed';
  await deps.store.markFailed(versionId, message, deps.clock.now(), deps.runId);
}

function languageOf(chunkLanguages: string[], fallback: string): string {
  return chunkLanguages.find((l) => l !== 'und') ?? fallback;
}

async function readManifest(storage: Storage, key: string): Promise<MediaManifest> {
  const bytes = await readObjectBytes(storage, key);
  if (!bytes) throw new Error('Media output (media.json) is missing');
  let json: unknown;
  try {
    json = JSON.parse(new TextDecoder().decode(bytes));
  } catch {
    throw new NonRetryableStepError('Media output (media.json) is not valid JSON');
  }
  const parsed = mediaManifestSchema.safeParse(json);
  if (!parsed.success) throw new NonRetryableStepError('Media output (media.json) is invalid');
  return parsed.data;
}

function videoMimeOf(contentType: string | undefined, key: string): DecisionVideoMime | null {
  const media = contentType?.split(';', 1)[0]?.trim().toLowerCase();
  if (media === 'video/mp4' || media === 'video/webm') return media;
  const lower = key.toLowerCase();
  if (lower.endsWith('.mp4')) return 'video/mp4';
  if (lower.endsWith('.webm')) return 'video/webm';
  return null;
}

/**
 * Loads native media clips for Clef-omni triage (fail-soft: returns `{}` if unavailable or over budget).
 * - Short MP4/WebM clips (<= 60s, <= 12 MiB) are sent whole so Clef-omni watches at 2 fps + hears soundtrack.
 * - Longer or non-MP4/WebM videos send up to 4 evenly spaced MP3 audio chunks (each <= 300s, <= 8 MiB).
 */
async function loadDecisionMedia(
  storage: Storage,
  sourceKey: string,
  manifest: MediaManifest,
): Promise<{
  audio?: DecisionMediaClip<DecisionAudioMime>[];
  videos?: DecisionMediaClip<DecisionVideoMime>[];
}> {
  try {
    if (manifest.durationMs > 0 && manifest.durationMs <= DECISION_MAX_VIDEO_DURATION_MS) {
      const head = await storage.head(sourceKey);
      const mimeType = head ? videoMimeOf(head.contentType, sourceKey) : null;
      if (head && mimeType && head.size > 0 && head.size <= DECISION_MAX_VIDEO_BYTES) {
        const bytes = await readObjectBytes(storage, sourceKey);
        if (bytes && bytes.byteLength > 0 && bytes.byteLength <= DECISION_MAX_VIDEO_BYTES) {
          return {
            videos: [{ bytes: toArrayBuffer(bytes), mimeType, durationMs: manifest.durationMs }],
          };
        }
      }
    }

    if (manifest.hasAudio && manifest.audioChunks.length > 0) {
      const eligible = manifest.audioChunks.filter(
        (c) => c.endMs - c.startMs <= DECISION_MAX_AUDIO_DURATION_MS,
      );
      const picked = evenlySpaced(eligible.length, DECISION_MAX_AUDIO_CLIPS)
        .map((idx) => eligible[idx])
        .filter((c): c is NonNullable<typeof c> => c !== undefined);
      const loaded = await Promise.all(
        picked.map(async (chunk) => ({
          durationMs: Math.max(0, chunk.endMs - chunk.startMs),
          bytes: await readObjectBytes(storage, chunk.key),
        })),
      );
      const audio: DecisionMediaClip<DecisionAudioMime>[] = [];
      let totalBytes = 0;
      for (const entry of loaded) {
        if (!entry.bytes) continue;
        const size = entry.bytes.byteLength;
        if (
          size <= 0 ||
          size > DECISION_MAX_AUDIO_BYTES ||
          totalBytes + size > DECISION_MAX_COMBINED_MEDIA_BYTES
        ) {
          continue;
        }
        audio.push({
          bytes: toArrayBuffer(entry.bytes),
          mimeType: 'audio/mpeg',
          durationMs: entry.durationMs,
        });
        totalBytes += size;
      }
      if (audio.length > 0) return { audio };
    }
  } catch {
    // Optional multimodal enhancement; fall back cleanly to keyframes + text state.
  }
  return {};
}
