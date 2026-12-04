import { afterEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from './api';
import {
  contentTypeOf,
  fileKeyOf,
  MultipartUpload,
  resumableUploads,
  validateFile,
  type ResumeStore,
  type UploadProgress,
} from './multipart';

const PART = 4;

/** A file of `size` bytes whose byte i is `i % 251`, so a part's content proves which slice was sent. */
function makeFile(size: number, name = 'cut.mp4', type = 'video/mp4'): File {
  const bytes = new Uint8Array(size).map((_, i) => i % 251);
  return new File([bytes], name, { type, lastModified: 1_700_000_000_000 });
}

function memoryStore(): ResumeStore & { data: Map<string, string> } {
  const data = new Map<string, string>();
  return {
    data,
    getItem: (k) => data.get(k) ?? null,
    setItem: (k, v) => void data.set(k, v),
    removeItem: (k) => void data.delete(k),
  };
}

const jsonRes = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const err = (status: number, message = 'nope') =>
  jsonRes({ error: { code: `http_${status}`, message } }, status);

interface Server {
  fetch: typeof fetch;
  parts: Map<number, number[]>;
  calls: { method: string; path: string; contentLength?: string | undefined }[];
  /** Overrides the answer to a part upload; return undefined to accept it. */
  failPart: (n: number, attempt: number) => Response | undefined;
  attempts: Map<number, number>;
}

/** A tiny stand-in for /api/admin/uploads: 4-byte parts, remembers what it stored. */
function fakeServer(size: number): Server {
  const server: Server = {
    parts: new Map(),
    calls: [],
    attempts: new Map(),
    failPart: () => undefined,
    fetch: (async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = String(input);
      const method = init?.method ?? 'GET';
      const headers = new Headers(init?.headers);
      const body = init?.body;
      server.calls.push({
        method,
        path,
        contentLength: body instanceof Blob ? String(body.size) : undefined,
      });
      if (method === 'POST' && path === '/api/admin/uploads') {
        return jsonRes({ uploadId: 'U1', partSize: PART, partCount: Math.ceil(size / PART) }, 201);
      }
      const part = /^\/api\/admin\/uploads\/U1\/parts\/(\d+)$/.exec(path);
      if (method === 'PUT' && part) {
        expect(headers.get('X-Vision-Request')).toBe('1');
        const n = Number(part[1]);
        const attempt = (server.attempts.get(n) ?? 0) + 1;
        server.attempts.set(n, attempt);
        const failure = server.failPart(n, attempt);
        if (failure) return failure;
        const bytes = new Uint8Array(await (body as Blob).arrayBuffer());
        server.parts.set(n, [...bytes]);
        return jsonRes({ partNumber: n, size: bytes.byteLength });
      }
      if (method === 'GET' && path === '/api/admin/uploads/U1') {
        return jsonRes({ uploadedParts: [...server.parts.keys()].sort((a, b) => a - b) });
      }
      if (method === 'POST' && path === '/api/admin/uploads/U1/complete') {
        return jsonRes({ videoId: 'V1', versionId: 'R1' });
      }
      if (method === 'DELETE' && path === '/api/admin/uploads/U1') {
        return new Response(null, { status: 204 });
      }
      return err(404);
    }) as typeof fetch,
  };
  return server;
}

const noWait = (ms?: number): Promise<void> => {
  void ms;
  return Promise.resolve();
};

const upload = (
  file: File,
  server: Server,
  store: ResumeStore,
  extra: Partial<ConstructorParameters<typeof MultipartUpload>[0]> = {},
) =>
  new MultipartUpload({
    file,
    kind: 'final',
    fetch: server.fetch,
    store,
    sleep: noWait,
    ...extra,
  });

describe('MultipartUpload', () => {
  it('uploads every part with its own slice and completes', async () => {
    const file = makeFile(10); // parts of 4, 4, 2
    const server = fakeServer(10);
    const result = await upload(file, server, memoryStore()).start();

    expect(result).toEqual({ videoId: 'V1', versionId: 'R1' });
    expect([...server.parts.keys()].sort()).toEqual([1, 2, 3]);
    expect(server.parts.get(1)).toEqual([0, 1, 2, 3]);
    expect(server.parts.get(3)).toEqual([8, 9]);
    // fetch sets Content-Length from the Blob: each part is sent as a Blob of exactly its size.
    const sizes = server.calls.filter((c) => c.method === 'PUT').map((c) => c.contentLength);
    expect(sizes.sort()).toEqual(['2', '4', '4']);
  });

  it('runs at most six parts at a time and skips the redundant GET on a fresh upload', async () => {
    const file = makeFile(4 * 12);
    const server = fakeServer(file.size);
    let running = 0;
    let peak = 0;
    const slow: typeof fetch = async (input, init) => {
      if (init?.method === 'PUT') {
        running += 1;
        peak = Math.max(peak, running);
        await new Promise((r) => setTimeout(r, 5));
        running -= 1;
      }
      return server.fetch(input, init);
    };
    await upload(file, server, memoryStore(), { fetch: slow }).start();
    expect(peak).toBe(6);
    expect(server.parts.size).toBe(12);
    expect(server.calls.filter((c) => c.method === 'GET')).toHaveLength(0);
  });

  it('uploads directly to presigned R2 URLs, refreshes expired 403 URLs, and sends ETags on complete', async () => {
    const file = makeFile(4 * 3); // 3 parts
    const store = memoryStore();
    const r2Puts: { url: string; credentials: RequestCredentials | undefined }[] = [];
    let part2Expired = true;
    let completeBody: unknown;

    const directFetch: typeof fetch = async (input, init) => {
      const url = String(input);
      const method = init?.method ?? 'GET';
      if (method === 'POST' && url === '/api/admin/uploads') {
        return jsonRes(
          {
            uploadId: 'U-DIRECT',
            partSize: PART,
            partCount: 3,
            directUpload: true,
            // Only parts 1 and 2 returned initially; part 3 must be fetched via /part-urls.
            partUrls: {
              '1': 'https://acc.eu.r2.cloudflarestorage.com/b/k?partNumber=1&v=1',
              '2': 'https://acc.eu.r2.cloudflarestorage.com/b/k?partNumber=2&v=1',
            },
          },
          201,
        );
      }
      if (method === 'POST' && url === '/api/admin/uploads/U-DIRECT/part-urls') {
        const body = JSON.parse(String(init?.body)) as { partNumbers: number[] };
        const partUrls: Record<string, string> = {};
        for (const n of body.partNumbers) {
          partUrls[String(n)] = `https://acc.eu.r2.cloudflarestorage.com/b/k?partNumber=${n}&v=2`;
        }
        return jsonRes({ partUrls });
      }
      if (method === 'PUT' && url.startsWith('https://acc.eu.r2.cloudflarestorage.com/')) {
        r2Puts.push({ url, credentials: init?.credentials });
        const partNum = new URL(url).searchParams.get('partNumber');
        const version = new URL(url).searchParams.get('v');
        if (partNum === '2' && version === '1' && part2Expired) {
          part2Expired = false;
          return new Response('expired', { status: 403 });
        }
        return new Response(null, { status: 200, headers: { ETag: `"etag-${partNum}"` } });
      }
      if (method === 'POST' && url === '/api/admin/uploads/U-DIRECT/complete') {
        completeBody = JSON.parse(String(init?.body));
        return jsonRes({ videoId: 'V9', versionId: 'R9' });
      }
      return err(404);
    };

    const result = await new MultipartUpload({
      file,
      kind: 'final',
      fetch: directFetch,
      store,
      sleep: noWait,
    }).start();

    expect(result).toEqual({ videoId: 'V9', versionId: 'R9' });
    // Every direct PUT omitted same-origin cookies.
    expect(r2Puts.every((p) => p.credentials === 'omit')).toBe(true);
    // Part 2 got refreshed on 403 and succeeded on v=2.
    expect(r2Puts.some((p) => p.url.includes('partNumber=2&v=2'))).toBe(true);
    expect(completeBody).toEqual({
      parts: [
        { partNumber: 1, etag: '"etag-1"' },
        { partNumber: 2, etag: '"etag-2"' },
        { partNumber: 3, etag: '"etag-3"' },
      ],
    });
    expect(store.data.size).toBe(0);
  });

  it('after a failure at part 3 and a reload, sends only the missing parts', async () => {
    const file = makeFile(4 * 6);
    const server = fakeServer(file.size);
    const store = memoryStore();
    // Part 3 never succeeds in the first session.
    server.failPart = (n) => (n === 3 ? err(500, 'storage down') : undefined);
    const firstProgress: UploadProgress[] = [];
    await expect(
      upload(file, server, store, {
        concurrency: 1,
        onProgress: (p) => firstProgress.push(p),
      }).start(),
    ).rejects.toMatchObject({ message: 'storage down' });
    expect(firstProgress.at(-1)?.state).toBe('error');
    expect([...server.parts.keys()]).toEqual([1, 2]);
    // The upload id survives in the store (this is what lives in localStorage across a reload).
    expect([...store.data.values()].join()).toContain('U1');

    // "Reload": a new instance for the same file; the server now accepts part 3.
    server.failPart = () => undefined;
    server.calls.length = 0;
    const result = await upload(file, server, store).start();
    expect(result).toEqual({ videoId: 'V1', versionId: 'R1' });

    const sent = server.calls
      .filter((c) => c.method === 'PUT')
      .map((c) => Number(/parts\/(\d+)$/.exec(c.path)?.[1]))
      .sort((a, b) => a - b);
    expect(sent).toEqual([3, 4, 5, 6]);
    expect(server.calls.some((c) => c.method === 'POST' && c.path === '/api/admin/uploads')).toBe(
      false,
    );
    expect(server.calls.filter((c) => c.path.endsWith('/complete'))).toHaveLength(1);
    // Done: nothing left to resume.
    expect(store.data.size).toBe(0);
    // And the assembled bytes are the file's.
    const assembled = [...server.parts.keys()]
      .sort((a, b) => a - b)
      .flatMap((n) => server.parts.get(n)!);
    expect(assembled).toEqual([...new Uint8Array(await file.arrayBuffer())]);
  });

  it('starts afresh when the stored upload no longer exists on the server', async () => {
    const file = makeFile(8);
    const server = fakeServer(8);
    const store = memoryStore();
    store.setItem(
      'vision.uploads',
      JSON.stringify({ [fileKeyOf(file)]: { uploadId: 'GONE', kind: 'final', partSize: PART } }),
    );
    const base = server.fetch;
    server.fetch = (async (input, init) =>
      String(input) === '/api/admin/uploads/GONE' ? err(404) : base(input, init)) as typeof fetch;
    const result = await upload(file, server, store).start();
    expect(result.videoId).toBe('V1');
    expect(server.calls.some((c) => c.method === 'POST' && c.path === '/api/admin/uploads')).toBe(
      true,
    );
  });

  it('retries a part up to three times with backoff, then gives up', async () => {
    const file = makeFile(4);
    const server = fakeServer(4);
    server.failPart = (_n, attempt) => (attempt <= 3 ? err(503) : undefined);
    const sleep = vi.fn((ms: number) => noWait(ms));
    await upload(file, server, memoryStore(), { sleep }).start();
    expect(server.attempts.get(1)).toBe(4);
    expect(sleep).toHaveBeenCalledTimes(3);
    const waits = sleep.mock.calls.map(([ms]) => ms as number);
    expect(waits[1]).toBeGreaterThan(waits[0] as number);

    const failing = fakeServer(4);
    failing.failPart = () => err(503, 'busy');
    await expect(upload(file, failing, memoryStore()).start()).rejects.toMatchObject({
      message: 'busy',
    });
    expect(failing.attempts.get(1)).toBe(4);
  });

  it('does not retry an answer a retry cannot change', async () => {
    const file = makeFile(4);
    const server = fakeServer(4);
    server.failPart = () => err(413, 'Part is too large');
    await expect(upload(file, server, memoryStore()).start()).rejects.toMatchObject({
      status: 413,
    });
    expect(server.attempts.get(1)).toBe(1);
  });

  it('keeps going when the network drops once', async () => {
    const file = makeFile(8);
    const server = fakeServer(8);
    let dropped = false;
    const flaky: typeof fetch = (input, init) => {
      if (init?.method === 'PUT' && !dropped) {
        dropped = true;
        return Promise.reject(new TypeError('Failed to fetch'));
      }
      return server.fetch(input, init);
    };
    await upload(file, server, memoryStore(), { fetch: flaky }).start();
    expect(server.parts.size).toBe(2);
  });

  it('pauses without losing parts and resumes with only the rest', async () => {
    const file = makeFile(4 * 5);
    const server = fakeServer(file.size);
    const store = memoryStore();
    const states: string[] = [];
    const up: MultipartUpload = upload(file, server, store, {
      concurrency: 1,
      onProgress: (p) => {
        states.push(p.state);
        if (p.uploadedBytes === 8 && p.state === 'uploading' && !states.includes('paused'))
          up.pause();
      },
    });
    const done = up.start();
    await vi.waitFor(() => expect(states).toContain('paused'));
    const stored = [...server.parts.keys()].sort();
    expect(stored.length).toBeGreaterThanOrEqual(2);
    expect(stored.length).toBeLessThan(5);

    server.calls.length = 0;
    up.resume();
    await expect(done).resolves.toEqual({ videoId: 'V1', versionId: 'R1' });
    const sent = server.calls.filter((c) => c.method === 'PUT').map((c) => c.path);
    for (const n of stored) expect(sent.some((p) => p.endsWith(`/parts/${n}`))).toBe(false);
    expect(server.parts.size).toBe(5);
  });

  it('cancel aborts the upload on the server and forgets it', async () => {
    const file = makeFile(8);
    const server = fakeServer(8);
    const store = memoryStore();
    const up: MultipartUpload = upload(file, server, store, {
      concurrency: 1,
      onProgress: (p) => {
        if (p.uploadedBytes === 4 && p.state === 'uploading') void up.cancel();
      },
    });
    await expect(up.start()).rejects.toMatchObject({ name: 'AbortError' });
    expect(
      server.calls.some((c) => c.method === 'DELETE' && c.path === '/api/admin/uploads/U1'),
    ).toBe(true);
    expect(store.data.size).toBe(0);
  });

  it('works when browser storage throws', async () => {
    const file = makeFile(8);
    const server = fakeServer(8);
    const broken: ResumeStore = {
      getItem: () => {
        throw new Error('blocked');
      },
      setItem: () => {
        throw new Error('blocked');
      },
      removeItem: () => {
        throw new Error('blocked');
      },
    };
    await expect(upload(file, server, broken).start()).resolves.toEqual({
      videoId: 'V1',
      versionId: 'R1',
    });
  });

  it('reports progress, speed and time left', async () => {
    let now = 0;
    const file = makeFile(4 * 4);
    const server = fakeServer(file.size);
    const seen: UploadProgress[] = [];
    const clocked: typeof fetch = async (input, init) => {
      if (init?.method === 'PUT') now += 1000; // each part takes one second
      return server.fetch(input, init);
    };
    await upload(file, server, memoryStore(), {
      fetch: clocked,
      concurrency: 1,
      now: () => now,
      onProgress: (p) => seen.push(p),
    }).start();
    const mid = seen.find((p) => p.uploadedBytes === 8 && p.state === 'uploading');
    expect(mid?.totalBytes).toBe(16);
    expect(mid?.bytesPerSecond).toBeCloseTo(4, 0);
    expect(mid?.etaSeconds).toBeCloseTo(2, 0);
    expect(seen.at(-1)?.state).toBe('done');
  });

  it('sends a source file for its video', async () => {
    const file = makeFile(4, 'raw.braw', '');
    const server = fakeServer(4);
    let created: unknown;
    const spy: typeof fetch = async (input, init) => {
      if (init?.method === 'POST' && String(input) === '/api/admin/uploads') {
        created = JSON.parse(String(init.body));
      }
      return server.fetch(input, init);
    };
    await upload(file, server, memoryStore(), {
      fetch: spy,
      kind: 'source',
      videoId: 'V9',
    }).start();
    expect(created).toEqual({
      kind: 'source',
      filename: 'raw.braw',
      size: 4,
      contentType: 'application/octet-stream',
      videoId: 'V9',
    });
  });
});

describe('validateFile', () => {
  const file = (name: string, type: string, size = 100) => {
    const f = new File(['x'], name, { type });
    Object.defineProperty(f, 'size', { value: size });
    return f;
  };

  it('accepts the final-cut types', () => {
    for (const [name, type] of [
      ['a.mp4', 'video/mp4'],
      ['a.mov', 'video/quicktime'],
      ['a.webm', 'video/webm'],
      ['a.mkv', 'video/x-matroska'],
    ] as const) {
      expect(validateFile(file(name, type), 'final')).toBeNull();
    }
  });

  it('reads the type from the extension when the browser gives none', () => {
    expect(contentTypeOf(file('Talk.MKV', ''))).toBe('video/x-matroska');
    expect(validateFile(file('Talk.mov', ''), 'final')).toBeNull();
  });

  it('explains why a final cut is refused', () => {
    expect(validateFile(file('notes.pdf', 'application/pdf'), 'final')).toMatch(
      /notes\.pdf.*MP4, MOV, WebM or MKV/,
    );
    expect(validateFile(file('big.mp4', 'video/mp4', 10 * 1024 ** 3 + 1), 'final')).toMatch(
      /10 GiB/,
    );
    expect(validateFile(file('empty.mp4', 'video/mp4', 0), 'final')).toMatch(/empty/);
  });

  it('lets a source file be any type but keeps the size limits', () => {
    expect(validateFile(file('raw.braw', ''), 'source')).toBeNull();
    expect(validateFile(file('x.zip', 'application/zip', 10 * 1024 ** 3 + 1), 'source')).toMatch(
      /10 GiB/,
    );
  });
});

/** Same bound as the JSON client: 15s, inside 15–20s. Part transfers must stay outside it. */
const DEADLINE_MS = 15_000;

function hang(signal?: AbortSignal | null): Promise<Response> {
  return new Promise((_resolve, reject) => {
    const abort = () => reject(new DOMException('The operation was aborted.', 'AbortError'));
    if (signal?.aborted) {
      abort();
      return;
    }
    signal?.addEventListener('abort', abort);
  });
}

describe('JSON create and complete deadline', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('rejects a create that never finishes with the network error after the deadline', async () => {
    vi.useFakeTimers();
    const file = makeFile(8);
    const fetchMock: typeof fetch = (_input, init) => hang(init?.signal);
    const up = new MultipartUpload({
      file,
      kind: 'final',
      fetch: fetchMock,
      store: memoryStore(),
      sleep: noWait,
    });
    let error: unknown;
    const pending = up.start().then(
      () => {
        error = new Error('resolved');
      },
      (err: unknown) => {
        error = err;
      },
    );
    await vi.advanceTimersByTimeAsync(0);
    expect(error).toBeUndefined();
    await vi.advanceTimersByTimeAsync(DEADLINE_MS - 1);
    expect(error).toBeUndefined();
    await vi.advanceTimersByTimeAsync(1);
    expect(error).toBeInstanceOf(ApiError);
    expect(error).toMatchObject({
      status: 0,
      code: 'network',
      message: 'Could not reach Vision. Check your connection and try again.',
    });
    await pending;
    expect(vi.getTimerCount()).toBe(0);
  });

  it('rejects a complete that never finishes with the network error after the deadline', async () => {
    vi.useFakeTimers();
    const file = makeFile(4);
    const server = fakeServer(4);
    const base = server.fetch;
    server.fetch = (async (input, init) => {
      const path = String(input);
      if ((init?.method ?? 'GET') === 'POST' && path.endsWith('/complete'))
        return hang(init?.signal);
      return base(input, init);
    }) as typeof fetch;
    let error: unknown;
    const pending = upload(file, server, memoryStore())
      .start()
      .then(
        () => {
          error = new Error('resolved');
        },
        (err: unknown) => {
          error = err;
        },
      );
    await vi.advanceTimersByTimeAsync(0);
    expect(error).toBeUndefined();
    await vi.advanceTimersByTimeAsync(DEADLINE_MS);
    expect(error).toBeInstanceOf(ApiError);
    expect(error).toMatchObject({ status: 0, code: 'network' });
    await pending;
  });

  it('keeps a cancel during create as an abort, ahead of the deadline', async () => {
    vi.useFakeTimers();
    const file = makeFile(8);
    const fetchMock: typeof fetch = (_input, init) => hang(init?.signal);
    const up = new MultipartUpload({
      file,
      kind: 'final',
      fetch: fetchMock,
      store: memoryStore(),
      sleep: noWait,
    });
    let error: unknown;
    const done = up.start().then(
      () => {
        error = new Error('resolved');
      },
      (err: unknown) => {
        error = err;
      },
    );
    await vi.advanceTimersByTimeAsync(1_000);
    const stopping = up.cancel();
    await vi.advanceTimersByTimeAsync(0);
    await done;
    expect(error).toMatchObject({ name: 'AbortError' });
    expect(error).not.toBeInstanceOf(ApiError);
    await stopping;
    expect(vi.getTimerCount()).toBe(0);
  });

  it('clears the deadline timer when create and complete succeed', async () => {
    vi.useFakeTimers();
    const file = makeFile(4);
    const server = fakeServer(4);
    const base = server.fetch;
    let release: ((response: Response) => void) | undefined;
    server.fetch = (async (input, init) => {
      if ((init?.method ?? 'GET') === 'POST' && String(input) === '/api/admin/uploads') {
        return new Promise<Response>((resolve) => {
          release = resolve;
        });
      }
      return base(input, init);
    }) as typeof fetch;
    const pending = upload(file, server, memoryStore()).start();
    await vi.advanceTimersByTimeAsync(0);
    expect(vi.getTimerCount()).toBe(1);
    if (!release) throw new Error('create was not called');
    release(jsonRes({ uploadId: 'U1', partSize: PART, partCount: 1 }, 201));
    await expect(pending).resolves.toEqual({ videoId: 'V1', versionId: 'R1' });
    expect(vi.getTimerCount()).toBe(0);
  });

  it('does not abort a part transfer when the deadline passes', async () => {
    vi.useFakeTimers();
    const file = makeFile(4);
    const server = fakeServer(4);
    const base = server.fetch;
    let partSignal: AbortSignal | undefined;
    server.fetch = (async (input, init) => {
      if (init?.method === 'PUT') {
        partSignal = init.signal ?? undefined;
        return hang(init.signal);
      }
      return base(input, init);
    }) as typeof fetch;
    const up = upload(file, server, memoryStore());
    let settled = false;
    const pending = up.start().then(
      () => {
        settled = true;
      },
      () => {
        settled = true;
      },
    );
    await vi.advanceTimersByTimeAsync(0);
    expect(partSignal).toBeDefined();
    await vi.advanceTimersByTimeAsync(25_000);
    expect(settled).toBe(false);
    expect(partSignal?.aborted).toBe(false);
    await up.cancel();
    await vi.advanceTimersByTimeAsync(0);
    await pending;
    expect(settled).toBe(true);
  });
});

describe('resumableUploads', () => {
  it('lists unfinished uploads of one kind from the stored keys', () => {
    const store = memoryStore();
    store.setItem(
      'vision.uploads',
      JSON.stringify({
        'My: talk.mp4:5000:1700000000000': { uploadId: 'A', kind: 'final', partSize: PART },
        'raw.braw:900:1': { uploadId: 'B', kind: 'source', videoId: 'V1', partSize: PART },
      }),
    );
    expect(resumableUploads('final', undefined, store)).toEqual([
      { name: 'My: talk.mp4', size: 5000 },
    ]);
    expect(resumableUploads('source', 'V1', store)).toEqual([{ name: 'raw.braw', size: 900 }]);
    expect(resumableUploads('source', 'V2', store)).toEqual([]);
  });
});

describe('MultipartUpload resume safety', () => {
  const saved = (file: File) => {
    const store = memoryStore();
    store.setItem(
      'vision.uploads',
      JSON.stringify({ [fileKeyOf(file)]: { uploadId: 'U1', kind: 'final', partSize: PART } }),
    );
    return store;
  };

  it.each([401, 403, 408, 429, 500])(
    'keeps the resume record and starts no new upload when the check answers %i',
    async (status) => {
      const file = makeFile(8);
      const server = fakeServer(8);
      const store = saved(file);
      const base = server.fetch;
      server.fetch = (async (input, init) =>
        String(input) === '/api/admin/uploads/U1' && (init?.method ?? 'GET') === 'GET'
          ? err(status)
          : base(input, init)) as typeof fetch;
      await expect(upload(file, server, store).start()).rejects.toMatchObject({ status });
      expect(store.data.size).toBe(1);
      expect(server.calls.some((c) => c.method === 'POST' && c.path === '/api/admin/uploads')).toBe(
        false,
      );
    },
  );

  it.each([404, 409, 410])('forgets the record and starts afresh on %i', async (status) => {
    const file = makeFile(8);
    const server = fakeServer(8);
    const store = saved(file);
    let first = true;
    const base = server.fetch;
    server.fetch = (async (input, init) => {
      if (first && String(input) === '/api/admin/uploads/U1' && (init?.method ?? 'GET') === 'GET') {
        first = false;
        return err(status);
      }
      return base(input, init);
    }) as typeof fetch;
    await expect(upload(file, server, store).start()).resolves.toMatchObject({ videoId: 'V1' });
    expect(server.calls.some((c) => c.method === 'POST' && c.path === '/api/admin/uploads')).toBe(
      true,
    );
  });

  it('ignores a pause while it is still starting: no error state, the upload goes on', async () => {
    const file = makeFile(8);
    const server = fakeServer(8);
    const states: string[] = [];
    const up: MultipartUpload = upload(file, server, memoryStore(), {
      onProgress: (p) => {
        states.push(p.state);
        if (p.state === 'starting') up.pause();
      },
    });
    await expect(up.start()).resolves.toMatchObject({ videoId: 'V1' });
    expect(states).not.toContain('error');
    expect(states).not.toContain('paused');
  });
});
