import {
  FINAL_CUT_CONTENT_TYPES,
  MAX_UPLOAD_BYTES,
  applyTransition,
  initialUploadPhase,
  loadUploadResume,
  transitionUpload,
  type StoredUploadResume,
  type TransitionLog,
  type UploadEffect,
  type UploadEvent,
  type UploadPhase,
} from '@vision/core';
import { ApiError, armRequestDeadline } from './api';
import { formatBytes } from './format';

/**
 * Resumable multipart upload to Vision (`/api/admin/uploads`).
 *
 * - Supports direct browser-to-R2 presigned PUTs when the server returns `directUpload: true`
 *   (zero Worker byte-proxying, zero per-part D1 writes), and falls back seamlessly to
 *   Worker-proxied part PUTs when R2 S3 credentials are absent (local dev / e2e).
 * - Each part is a `Blob.slice` (8 MiB by default). Up to six parts travel in parallel; failed
 *   parts retry (network errors, 408, 429, 5xx) with exponential backoff.
 * - Uses `XMLHttpRequest` in browsers for live byte-level progress/ETA updates while parts are
 *   in flight (falls back to `fetch` when a custom `options.fetch` is injected in tests).
 * - `{uploadId, partSize, directUpload, etags}` is persisted in localStorage keyed by
 *   name + size + lastModified so reloads resume without re-uploading completed parts.
 */

export type UploadKind = 'final' | 'source';
export type UploadState =
  'idle' | 'starting' | 'uploading' | 'paused' | 'completing' | 'done' | 'error' | 'cancelled';

export interface UploadProgress {
  state: UploadState;
  uploadedBytes: number;
  totalBytes: number;
  /** Over the last few seconds; 0 until bytes have moved. */
  bytesPerSecond: number;
  /** Null while unknown. */
  etaSeconds: number | null;
}

export interface UploadResult {
  videoId: string;
  versionId?: string;
  sourceId?: string;
}

/** The part of `Storage` the resume record needs. */
export interface ResumeStore {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export type UploadFile = Pick<File, 'name' | 'size' | 'type' | 'lastModified' | 'slice'>;

export interface MultipartOptions {
  file: UploadFile;
  kind: UploadKind;
  /** Final: replace this video with a new version. Source: the video the file belongs to. */
  videoId?: string | undefined;
  /** Origin flag. Only a new story stores it. */
  synthetic?: boolean | undefined;
  onProgress?: (progress: UploadProgress) => void;
  concurrency?: number;
  /** Retries per part after the first attempt. */
  retries?: number;
  fetch?: typeof fetch;
  store?: ResumeStore | null;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
}

const STORE_KEY = 'vision.uploads';
const SPEED_WINDOW_MS = 10_000;
const PROGRESS_THROTTLE_MS = 120;
const BACKOFF_BASE_MS = 500;
const PRESIGN_BATCH_SIZE = 100;
const API = '/api/admin/uploads';

type Resume = StoredUploadResume;

const uploadLog: TransitionLog = (event, data) => {
  console.warn(event, data);
};

/** Identifies a file across page loads. */
export const fileKeyOf = (file: Pick<UploadFile, 'name' | 'size' | 'lastModified'>) =>
  `${file.name}:${file.size}:${file.lastModified}`;

const EXTENSION_TYPES: Record<string, string> = {
  mp4: 'video/mp4',
  m4v: 'video/mp4',
  mov: 'video/quicktime',
  webm: 'video/webm',
  mkv: 'video/x-matroska',
};

/** The media type to send: the browser's, else guessed from the extension, else a generic one. */
export function contentTypeOf(file: Pick<UploadFile, 'name' | 'type'>): string {
  const declared = (file.type.split(';')[0] ?? '').trim().toLowerCase();
  if (declared) return declared;
  const extension = file.name.split('.').pop()?.toLowerCase() ?? '';
  return EXTENSION_TYPES[extension] ?? 'application/octet-stream';
}

/** Why `file` cannot be uploaded as `kind`, in words for the admin, or null when it can. */
export function validateFile(file: UploadFile, kind: UploadKind): string | null {
  if (file.size === 0) return `${file.name} is empty.`;
  if (file.size > MAX_UPLOAD_BYTES) {
    return `${file.name} is ${formatBytes(file.size)}, which is larger than 10 GiB.`;
  }
  if (
    kind === 'final' &&
    !(FINAL_CUT_CONTENT_TYPES as readonly string[]).includes(contentTypeOf(file))
  ) {
    return `${file.name} is not a supported video type. Use MP4, MOV, WebM or MKV.`;
  }
  return null;
}

/**
 * Unfinished uploads kept from an earlier visit for `kind` (and `videoId`): choosing the same file again continues
 * them. Names and sizes come from the file key.
 */
export function resumableUploads(
  kind: UploadKind,
  videoId?: string,
  store: ResumeStore | null = browserStore(),
): { name: string; size: number }[] {
  try {
    const parsed: unknown = JSON.parse(store?.getItem(STORE_KEY) ?? '{}');
    if (!parsed || typeof parsed !== 'object') return [];
    return Object.entries(parsed as Record<string, unknown>)
      .filter(([, r]) => {
        const resume = loadUploadResume(r);
        return resume !== null && resume.kind === kind && resume.videoId === videoId;
      })
      .flatMap(([key]) => {
        const match = /^(.*):(\d+):\d+$/.exec(key);
        return match ? [{ name: match[1] as string, size: Number(match[2]) }] : [];
      });
  } catch {
    return [];
  }
}

function browserStore(): ResumeStore | null {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

const abortError = () => new DOMException('The upload was stopped.', 'AbortError');

/** Failures a retry cannot fix: the server understood and refused. */
const retryable = (err: unknown): boolean =>
  !(err instanceof ApiError) ||
  err.status === 0 ||
  err.status === 408 ||
  err.status === 429 ||
  err.status >= 500;

export class MultipartUpload {
  private readonly o: Required<
    Pick<MultipartOptions, 'concurrency' | 'retries' | 'fetch' | 'sleep' | 'now'>
  > &
    MultipartOptions;
  private readonly useXhr: boolean;
  private readonly store: ResumeStore | null;
  private phase: UploadPhase = initialUploadPhase();
  private uploaded = new Set<number>();
  private etags = new Map<number, string>();
  private partUrls = new Map<number, string>();
  private presignInFlight: Promise<void> | null = null;
  private inFlightBytes = new Map<number, number>();
  private lastProgressReportAt = 0;
  private directUpload = false;
  private partSize = 0;
  private samples: { at: number; bytes: number }[] = [];
  private controller = new AbortController();
  /** `pause` and `cancel` say why the controller was aborted. */
  private stopReason: 'pause' | 'cancel' | null = null;
  private resumeWaiter: (() => void) | null = null;

  constructor(options: MultipartOptions) {
    this.useXhr = options.fetch === undefined && typeof XMLHttpRequest !== 'undefined';
    this.o = {
      concurrency: 6,
      retries: 3,
      fetch: (...args) => fetch(...args),
      sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
      now: () => Date.now(),
      ...options,
    };
    this.store = options.store === undefined ? browserStore() : options.store;
  }

  /** Uploads the file and resolves with what the server created. Rejects on failure, or with AbortError on cancel. */
  async start(): Promise<UploadResult> {
    try {
      // One file is already the only thing this object sends, so the queue slot is free.
      if (!this.applyEvent({ type: 'start', slotFree: true })) {
        throw new ApiError(409, 'conflict', 'The upload could not be started.');
      }
      const existing = await this.findResume();
      let resume = existing?.resume;
      let knownParts = existing?.uploadedParts;
      for (let round = 0; ; round += 1) {
        if (!resume) {
          const created = await this.create();
          resume = created.resume;
          // Brand-new upload starts with zero parts on the server — skip redundant GET.
          knownParts = new Set<number>();
        }
        this.partSize = resume.partSize;
        this.directUpload = resume.directUpload === true;
        this.uploaded = knownParts ?? (await this.serverParts(resume.uploadId));
        knownParts = undefined;
        // Restore any direct-upload ETags saved locally across reloads.
        if (resume.etags) {
          for (const [k, etag] of Object.entries(resume.etags)) {
            const n = Number(k);
            if (Number.isInteger(n) && n >= 1) {
              this.etags.set(n, etag);
              this.uploaded.add(n);
            }
          }
        }
        await this.sendParts(resume);
        if (!this.applyEvent({ type: 'complete' })) {
          throw new ApiError(409, 'conflict', 'The upload could not be completed.');
        }
        const result = await this.complete(resume.uploadId);
        if (result) {
          this.inFlightBytes.clear();
          this.uploaded = new Set(Array.from({ length: this.partCount }, (_, i) => i + 1));
          if (!this.applyEvent({ type: 'succeed' })) {
            throw new ApiError(409, 'conflict', 'The upload could not be completed.');
          }
          return result;
        }
        // The server lacks parts it should have: clear stale local ETags for missing parts and resend.
        if (round >= 2) throw new ApiError(409, 'conflict', 'The upload could not be completed.');
      }
    } catch (err) {
      this.inFlightBytes.clear();
      if (this.stopReason === 'cancel') {
        this.applyEvent({ type: 'cancel' });
        throw abortError();
      }
      const message =
        err instanceof Error ? err.message : 'The upload stopped. Try again to continue.';
      this.applyEvent({ type: 'fail', message });
      throw err;
    }
  }

  /** Stops sending after the parts in flight are abandoned; `resume()` carries on with what is missing. */
  pause(): void {
    // Only while parts are being sent. During setup the move is rejected and nothing is aborted, so the
    // upload does not end as an error.
    this.applyEvent({ type: 'pause' });
  }

  resume(): void {
    this.applyEvent({ type: 'resume' });
  }

  /** Aborts on the server and forgets the upload. A finished or refused upload is left as it is. */
  async cancel(): Promise<void> {
    const decision = transitionUpload(this.phase, { type: 'cancel' });
    const applied = applyTransition(this.phase, decision, uploadLog);
    if (!decision.ok) return;
    const resume = applied.effects.includes('deleteRemote')
      ? this.readAll()[fileKeyOf(this.o.file)]
      : undefined;
    this.phase = applied.state;
    this.applyEffects(applied.effects);
    if (resume) {
      try {
        await this.request(`${API}/${resume.uploadId}`, { method: 'DELETE', detached: true });
      } catch {
        // Already gone or unreachable: the server's own cleanup expires it.
      }
    }
    this.report();
  }

  // ------------------------------------------------------------------ steps

  /** `stopReason` as it is now: it changes while an `await` is pending, which narrowing cannot see. */
  private get stopped() {
    return this.stopReason;
  }

  private get partCount() {
    return Math.max(1, Math.ceil(this.o.file.size / (this.partSize || this.o.file.size)));
  }

  private async findResume(): Promise<{ resume: Resume; uploadedParts: Set<number> } | undefined> {
    const saved = loadUploadResume(this.readAll()[fileKeyOf(this.o.file)]);
    if (!saved || saved.kind !== this.o.kind || saved.videoId !== this.o.videoId) return undefined;
    try {
      const { uploadedParts } = await this.request<{ uploadedParts: number[] }>(
        `${API}/${saved.uploadId}`,
      );
      return { resume: saved, uploadedParts: new Set(uploadedParts) };
    } catch (err) {
      // Only "gone" or "already completed" means the record is useless. A 401 (session ended), 403, 408 or 429
      // says nothing about the upload: keep the record so a multi-GB upload is not restarted from zero.
      if (err instanceof ApiError && [404, 409, 410].includes(err.status)) {
        this.forget();
        return undefined;
      }
      throw err;
    }
  }

  private async create(): Promise<{ resume: Resume }> {
    const { file, kind, videoId, synthetic } = this.o;
    const created = await this.request<{
      uploadId: string;
      partSize: number;
      directUpload?: boolean;
      partUrls?: Record<string, string>;
    }>(API, {
      method: 'POST',
      deadline: true,
      json: {
        kind,
        filename: file.name,
        size: file.size,
        contentType: contentTypeOf(file),
        ...(videoId ? { videoId } : {}),
        ...(synthetic && !videoId ? { synthetic: true } : {}),
      },
    });
    if (created.partUrls) {
      for (const [k, url] of Object.entries(created.partUrls)) {
        this.partUrls.set(Number(k), url);
      }
    }
    const resume: Resume = {
      version: 1,
      uploadId: created.uploadId,
      kind,
      partSize: created.partSize,
      ...(videoId ? { videoId } : {}),
      ...(created.directUpload ? { directUpload: true, etags: {} } : {}),
    };
    const all = this.readAll();
    all[fileKeyOf(file)] = resume;
    this.writeAll(all);
    return { resume };
  }

  private async serverParts(uploadId: string): Promise<Set<number>> {
    const { uploadedParts } = await this.request<{ uploadedParts: number[] }>(
      `${API}/${uploadId}`,
      {},
    );
    return new Set(uploadedParts);
  }

  private async ensurePartUrl(
    uploadId: string,
    n: number,
    pending: readonly number[],
  ): Promise<string> {
    for (;;) {
      const cached = this.partUrls.get(n);
      if (cached) return cached;
      if (this.presignInFlight) {
        await this.presignInFlight;
        continue;
      }
      const batch: number[] = [n];
      for (const candidate of pending) {
        if (batch.length >= PRESIGN_BATCH_SIZE) break;
        if (candidate !== n && !this.partUrls.has(candidate)) batch.push(candidate);
      }
      batch.sort((a, b) => a - b);
      const req = (async () => {
        const { partUrls } = await this.request<{ partUrls: Record<string, string> }>(
          `${API}/${uploadId}/part-urls`,
          { method: 'POST', deadline: true, json: { partNumbers: batch } },
        );
        for (const [k, url] of Object.entries(partUrls)) {
          this.partUrls.set(Number(k), url);
        }
      })();
      this.presignInFlight = req;
      try {
        await req;
      } finally {
        if (this.presignInFlight === req) this.presignInFlight = null;
      }
      const fetched = this.partUrls.get(n);
      if (!fetched) throw new ApiError(500, 'presign_missing', 'Could not prepare part upload.');
      return fetched;
    }
  }

  /** Sends every part the server does not have, six at a time; waits out a pause. */
  private async sendParts(resume: Resume): Promise<void> {
    for (;;) {
      const queue = Array.from({ length: this.partCount }, (_, i) => i + 1).filter(
        (n) => !this.uploaded.has(n),
      );
      if (!this.applyEvent({ type: 'partsSending' })) {
        throw new ApiError(409, 'conflict', 'The upload could not be completed.');
      }
      if (queue.length === 0) return;
      if (this.samples.length === 0) this.samples.push({ at: this.o.now(), bytes: 0 });

      let failure: unknown;
      const worker = async () => {
        for (let n = queue.shift(); n !== undefined; n = queue.shift()) {
          if (failure !== undefined || this.controller.signal.aborted) return;
          try {
            await this.sendPart(resume, n, queue);
          } catch (err) {
            failure ??= err;
            // One part has run out of retries: stop the others rather than send more of a doomed upload.
            this.controller.abort();
            return;
          }
        }
      };
      await Promise.all(Array.from({ length: Math.min(this.o.concurrency, queue.length) }, worker));
      this.inFlightBytes.clear();
      if (failure === undefined && !this.controller.signal.aborted) return;

      if (this.stopReason === 'cancel') throw abortError();
      if (this.stopReason === 'pause') {
        await new Promise<void>((resolve) => (this.resumeWaiter = resolve));
        this.resumeWaiter = null;
        if (this.stopped === 'cancel') throw abortError();
        // After parts were abandoned mid-flight, re-sync with the server (plus locally stored ETags for direct uploads).
        const onServer = await this.serverParts(resume.uploadId);
        this.uploaded = new Set([...onServer, ...this.etags.keys()]);
        continue;
      }
      throw failure;
    }
  }

  private async sendPart(resume: Resume, n: number, pending: readonly number[]): Promise<void> {
    const { file } = this.o;
    const start = (n - 1) * this.partSize;
    const blob = file.slice(start, Math.min(file.size, start + this.partSize));
    let etag: string | undefined;
    for (let attempt = 0; ; attempt += 1) {
      try {
        if (this.directUpload) {
          const url = await this.ensurePartUrl(resume.uploadId, n, pending);
          etag = await this.putDirectPart(url, blob, n);
        } else {
          await this.putProxyPart(resume.uploadId, n, blob);
        }
        break;
      } catch (err) {
        this.inFlightBytes.delete(n);
        if (this.controller.signal.aborted) throw err;
        // A 403 on a direct R2 PUT usually means the 15-min presigned URL expired mid-upload; refresh once.
        if (this.directUpload && err instanceof ApiError && err.status === 403 && attempt === 0) {
          this.partUrls.delete(n);
          continue;
        }
        if (!retryable(err) || attempt >= this.o.retries) throw err;
        await this.o.sleep(BACKOFF_BASE_MS * 2 ** attempt);
        if (this.controller.signal.aborted) throw err;
      }
    }
    this.inFlightBytes.delete(n);
    this.uploaded.add(n);
    if (etag) {
      this.etags.set(n, etag);
      this.persistEtag(resume, n, etag);
    }
    if (!this.useXhr) this.recordSample(blob.size);
    this.report();
  }

  private async putProxyPart(uploadId: string, n: number, blob: Blob): Promise<void> {
    if (this.useXhr) {
      await this.xhrPut(`${API}/${uploadId}/parts/${n}`, blob, n, {
        withCredentials: true,
        headers: {
          'X-Vision-Request': '1',
          Accept: 'application/json',
          'Content-Type': 'application/octet-stream',
        },
      });
      return;
    }
    await this.request(`${API}/${uploadId}/parts/${n}`, {
      method: 'PUT',
      body: blob,
      contentType: 'application/octet-stream',
    });
  }

  private async putDirectPart(url: string, blob: Blob, n: number): Promise<string> {
    if (this.useXhr) {
      const etag = await this.xhrPut(url, blob, n, { withCredentials: false, headers: {} });
      if (!etag) {
        throw new ApiError(
          0,
          'cors_etag_missing',
          'Direct storage upload succeeded without exposing ETag (check R2 CORS ExposeHeaders).',
        );
      }
      return etag;
    }
    const signal = this.controller.signal;
    if (signal.aborted) throw abortError();
    let res: Response;
    try {
      res = await this.o.fetch(url, {
        method: 'PUT',
        body: blob,
        credentials: 'omit',
        signal,
      });
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') throw err;
      throw new ApiError(
        0,
        'network',
        'Could not reach storage. Check your connection and try again.',
      );
    }
    if (!res.ok) {
      throw new ApiError(res.status, `http_${res.status}`, 'Part upload failed. Try again.');
    }
    const etag = res.headers.get('etag')?.trim();
    if (!etag) {
      throw new ApiError(
        0,
        'cors_etag_missing',
        'Direct storage upload succeeded without exposing ETag (check R2 CORS ExposeHeaders).',
      );
    }
    return etag;
  }

  private xhrPut(
    url: string,
    blob: Blob,
    partNumber: number,
    opts: { withCredentials: boolean; headers: Record<string, string> },
  ): Promise<string | undefined> {
    const signal = this.controller.signal;
    if (signal.aborted) return Promise.reject(abortError());
    return new Promise((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      const onAbort = () => xhr.abort();
      signal.addEventListener('abort', onAbort, { once: true });
      const cleanup = () => signal.removeEventListener('abort', onAbort);

      xhr.open('PUT', url, true);
      xhr.withCredentials = opts.withCredentials;
      for (const [k, v] of Object.entries(opts.headers)) xhr.setRequestHeader(k, v);

      let prevLoaded = 0;
      xhr.upload.onprogress = (ev) => {
        const loaded = Math.min(blob.size, ev.loaded);
        const delta = loaded - prevLoaded;
        prevLoaded = loaded;
        this.inFlightBytes.set(partNumber, loaded);
        if (delta > 0) this.recordSample(delta);
        const now = this.o.now();
        if (now - this.lastProgressReportAt >= PROGRESS_THROTTLE_MS) {
          this.lastProgressReportAt = now;
          this.report();
        }
      };

      xhr.onload = () => {
        cleanup();
        if (xhr.status >= 200 && xhr.status < 300) {
          const remainder = blob.size - prevLoaded;
          if (remainder > 0) this.recordSample(remainder);
          resolve(xhr.getResponseHeader('ETag')?.trim() || undefined);
          return;
        }
        let payload: { error?: { code?: string; message?: string; details?: unknown } } | undefined;
        try {
          payload = xhr.responseText ? JSON.parse(xhr.responseText) : undefined;
        } catch {
          payload = undefined;
        }
        const e = payload?.error;
        reject(
          new ApiError(
            xhr.status,
            e?.code ?? `http_${xhr.status}`,
            e?.message ?? 'Something went wrong. Try again.',
            e?.details,
          ),
        );
      };
      xhr.onerror = () => {
        cleanup();
        reject(
          new ApiError(
            0,
            'network',
            'Could not reach Vision. Check your connection and try again.',
          ),
        );
      };
      xhr.onabort = () => {
        cleanup();
        reject(abortError());
      };
      xhr.send(blob);
    });
  }

  private recordSample(bytes: number) {
    if (bytes <= 0) return;
    this.samples.push({ at: this.o.now(), bytes });
    // Keep one sample before the window as its starting point.
    while (
      this.samples.length > 2 &&
      this.o.now() - (this.samples[1] as { at: number }).at > SPEED_WINDOW_MS
    ) {
      this.samples.shift();
    }
  }

  private persistEtag(resume: Resume, partNumber: number, etag: string) {
    const all = this.readAll();
    const key = fileKeyOf(this.o.file);
    const current = all[key] ?? resume;
    all[key] = {
      ...current,
      directUpload: true,
      etags: { ...(current.etags ?? {}), [String(partNumber)]: etag },
    };
    this.writeAll(all);
  }

  /** The result, or null when the server reports parts it does not have (then they are fetched again). */
  private async complete(uploadId: string): Promise<UploadResult | null> {
    const parts =
      this.directUpload && this.etags.size > 0
        ? [...this.etags.entries()]
            .sort(([a], [b]) => a - b)
            .map(([partNumber, etag]) => ({ partNumber, etag }))
        : undefined;
    try {
      return await this.request<UploadResult>(`${API}/${uploadId}/complete`, {
        method: 'POST',
        deadline: true,
        ...(parts ? { json: { parts } } : {}),
      });
    } catch (err) {
      if (err instanceof ApiError && err.status === 409) {
        const missing = (err.details as { missingParts?: unknown } | undefined)?.missingParts;
        if (Array.isArray(missing) && missing.length > 0) {
          for (const m of missing) {
            if (typeof m === 'number') {
              this.uploaded.delete(m);
              this.etags.delete(m);
              this.partUrls.delete(m);
            }
          }
          return null;
        }
      }
      throw err;
    }
  }

  // ------------------------------------------------------------------ plumbing

  private async request<T = unknown>(
    path: string,
    init: {
      method?: string;
      json?: unknown;
      body?: Blob;
      contentType?: string;
      /** Not tied to pause or cancel (the call that cleans up after a cancel). */
      detached?: boolean;
      /**
       * JSON create and complete only. A part body is the large transfer and must not get a deadline,
       * even if this is set.
       */
      deadline?: boolean;
    } = {},
  ): Promise<T> {
    const headers: Record<string, string> = { 'X-Vision-Request': '1', Accept: 'application/json' };
    const req: RequestInit = {
      method: init.method ?? 'GET',
      headers,
      credentials: 'same-origin',
    };
    if (!init.detached) req.signal = this.controller.signal;
    if (init.json !== undefined) {
      headers['Content-Type'] = 'application/json';
      req.body = JSON.stringify(init.json);
    } else if (init.body) {
      headers['Content-Type'] = init.contentType ?? 'application/octet-stream';
      req.body = init.body;
    }
    if (req.signal?.aborted) throw abortError();
    // Part bytes travel as a Blob. The deadline covers the JSON calls only.
    const deadline =
      init.deadline === true && init.body === undefined
        ? armRequestDeadline(req.signal ?? undefined)
        : undefined;
    if (deadline) req.signal = deadline.signal;
    try {
      const res = await this.o.fetch(path, req);
      const text = await res.text();
      let payload: unknown;
      try {
        payload = text ? JSON.parse(text) : undefined;
      } catch {
        payload = undefined;
      }
      if (!res.ok) {
        const e = (
          payload as { error?: { code?: string; message?: string; details?: unknown } } | undefined
        )?.error;
        throw new ApiError(
          res.status,
          e?.code ?? `http_${res.status}`,
          e?.message ?? 'Something went wrong. Try again.',
          e?.details,
        );
      }
      return payload as T;
    } catch (err) {
      if (err instanceof ApiError) throw err;
      if (err instanceof DOMException && err.name === 'AbortError' && !deadline?.expired()) {
        throw err;
      }
      throw new ApiError(
        0,
        'network',
        'Could not reach Vision. Check your connection and try again.',
      );
    } finally {
      deadline?.clear();
    }
  }

  /** The phase the progress report shows. This object never queues or rejects a file. */
  private get state(): UploadState {
    return this.phase.status === 'queued' || this.phase.status === 'rejected'
      ? 'idle'
      : this.phase.status;
  }

  /** The only place this object's phase changes. A rejection is logged and the phase stays. */
  private applyEvent(event: UploadEvent): boolean {
    const decision = transitionUpload(this.phase, event);
    const applied = applyTransition(this.phase, decision, uploadLog);
    if (!decision.ok) return false;
    this.phase = applied.state;
    this.applyEffects(applied.effects);
    this.report();
    return true;
  }

  private applyEffects(effects: readonly UploadEffect[]): void {
    for (const effect of effects) {
      if (effect === 'abortPause') {
        this.stopReason = 'pause';
        this.controller.abort();
      } else if (effect === 'releasePause') {
        this.stopReason = null;
        this.controller = new AbortController();
        this.resumeWaiter?.();
      } else if (effect === 'abortCancel') {
        this.stopReason = 'cancel';
        this.controller.abort();
        this.resumeWaiter?.();
      } else if (effect === 'forgetResume') {
        this.forget();
      }
    }
  }

  private report() {
    const { file, onProgress } = this.o;
    if (!onProgress) return;
    const completedBytes = [...this.uploaded].reduce(
      (sum, n) => sum + Math.min(this.partSize, file.size - (n - 1) * this.partSize),
      0,
    );
    let activeBytes = 0;
    for (const [n, loaded] of this.inFlightBytes) {
      if (!this.uploaded.has(n)) activeBytes += loaded;
    }
    const uploadedBytes = Math.min(file.size, completedBytes + activeBytes);
    // Bytes transferred after the first sample, over the time since it: the speed of the last few seconds.
    const first = this.samples[0];
    const last = this.samples[this.samples.length - 1];
    let bytesPerSecond = 0;
    if (first && last && last.at > first.at) {
      const bytes = this.samples.slice(1).reduce((sum, s) => sum + s.bytes, 0);
      bytesPerSecond = bytes / ((last.at - first.at) / 1000);
    }
    const left = file.size - uploadedBytes;
    onProgress({
      state: this.state,
      uploadedBytes,
      totalBytes: file.size,
      bytesPerSecond,
      etaSeconds: left === 0 ? 0 : bytesPerSecond > 0 ? left / bytesPerSecond : null,
    });
  }

  private readAll(): Record<string, Resume> {
    try {
      const raw = this.store?.getItem(STORE_KEY);
      const parsed: unknown = raw ? JSON.parse(raw) : {};
      return parsed && typeof parsed === 'object' ? (parsed as Record<string, Resume>) : {};
    } catch {
      return {};
    }
  }

  private writeAll(all: Record<string, Resume>) {
    try {
      if (Object.keys(all).length === 0) this.store?.removeItem(STORE_KEY);
      else this.store?.setItem(STORE_KEY, JSON.stringify(all));
    } catch {
      /* storage unavailable: the upload still works, it just cannot resume after a reload */
    }
  }

  private forget() {
    const all = this.readAll();
    delete all[fileKeyOf(this.o.file)];
    this.writeAll(all);
  }
}
