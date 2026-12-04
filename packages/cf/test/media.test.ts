import { env } from 'cloudflare:test';
import { AppError, MEDIA_TOKEN_TTL_MS, verifyMediaToken, type MediaJobs } from '@vision/core';
import { beforeEach, describe, expect, it } from 'vitest';
import { ContainerMediaJobs, FakeMediaJobs, R2Storage, type VisionMedia } from '../src/index.js';
import { FIXTURE_FILES, FIXTURE_PREFIX } from '../src/media/fixture-data.js';

const storage = new R2Storage(env.BUCKET);
const dec = new TextDecoder();

beforeEach(async () => {
  const { objects } = await env.BUCKET.list();
  if (objects.length > 0) await env.BUCKET.delete(objects.map((o) => o.key));
});

const PREFIX = 'videos/vid1/versions/ver1/';
const job = {
  jobId: 'job-1',
  versionId: 'ver1',
  sourceKey: 'videos/vid1/source/original.mp4',
  outputPrefix: PREFIX,
};

describe('FakeMediaJobs', () => {
  it('copies the fixture tree under the output prefix with content types', async () => {
    const media = new FakeMediaJobs(storage);
    await media.start(job);
    const keys = (await storage.list(PREFIX)).map((o) => o.key);
    expect(keys).toHaveLength(FIXTURE_FILES.length);
    expect(keys).toEqual(
      expect.arrayContaining([
        `${PREFIX}hls/master.m3u8`,
        `${PREFIX}hls/480p/index.m3u8`,
        `${PREFIX}poster.jpg`,
        `${PREFIX}frames/000.jpg`,
        `${PREFIX}analysis/audio/0.mp3`,
        `${PREFIX}analysis/media.json`,
      ]),
    );
    expect(await storage.head(`${PREFIX}hls/master.m3u8`)).toMatchObject({
      contentType: 'application/vnd.apple.mpegurl',
    });
    expect(await storage.head(`${PREFIX}poster.jpg`)).toMatchObject({ contentType: 'image/jpeg' });
    expect(await storage.head(`${PREFIX}analysis/media.json`)).toMatchObject({
      contentType: 'application/json',
    });
    // nothing leaks outside the prefix
    expect((await storage.list('')).every((o) => o.key.startsWith(PREFIX))).toBe(true);
  });

  it('is a single 480p rendition with three frames, one audio chunk and OCR for ACME Logistics', async () => {
    await new FakeMediaJobs(storage).start(job);
    const raw = await (await storage.get(`${PREFIX}analysis/media.json`))!.body;
    const media = JSON.parse(dec.decode(await new Response(raw).arrayBuffer())) as {
      renditions: { height: number; playlistKey: string }[];
      posterKey: string;
      audioChunks: { key: string }[];
      frames: { key: string; ocr: { text: string }[] }[];
    };
    expect(media.renditions).toHaveLength(1);
    expect(media.renditions[0]?.height).toBe(480);
    expect(media.frames).toHaveLength(3);
    expect(media.audioChunks).toHaveLength(1);
    expect(media.frames[0]?.ocr.map((o) => o.text).join(' ')).toContain('ACME Logistics');
  });

  it('rewrites every key in media.json to the real prefix, and every one resolves to an object', async () => {
    await new FakeMediaJobs(storage).start(job);
    const text = dec.decode(
      await new Response((await storage.get(`${PREFIX}analysis/media.json`))!.body).arrayBuffer(),
    );
    expect(text).not.toContain(FIXTURE_PREFIX);
    const keys = [...text.matchAll(/"((?:playlistKey|posterKey|key))":"([^"]+)"/g)].map(
      (m) => m[2]!,
    );
    expect(keys.length).toBeGreaterThanOrEqual(6);
    for (const key of keys) {
      expect(key.startsWith(PREFIX), key).toBe(true);
      expect(await storage.head(key), key).not.toBeNull();
    }
  });

  it('writes media.json last (its presence means every output exists)', async () => {
    const order: string[] = [];
    const spy = {
      put: (key: string, body: Uint8Array | string, opts: { contentType: string }) => {
        order.push(key);
        return storage.put(key, body, opts);
      },
    } as unknown as R2Storage;
    await new FakeMediaJobs(spy).start(job);
    expect(order.at(-1)).toBe(`${PREFIX}analysis/media.json`);
    expect(order.filter((k) => k.endsWith('media.json'))).toHaveLength(1);
  });

  it('serves segments byte for byte', async () => {
    await new FakeMediaJobs(storage).start(job);
    const seg = FIXTURE_FILES.find((f) => f.path === 'hls/480p/seg_00000.ts')!;
    const stored = new Uint8Array(
      await new Response((await storage.get(`${PREFIX}hls/480p/seg_00000.ts`))!.body).arrayBuffer(),
    );
    expect(stored).toEqual(Uint8Array.from(atob(seg.base64), (c) => c.charCodeAt(0)));
  });

  it('reports done', async () => {
    const media: MediaJobs = new FakeMediaJobs(storage);
    await media.start(job);
    expect(await media.status('job-1')).toEqual({ state: 'done', phase: 'done' });
  });
});

const SECRET = 'test-media-secret-0123456789abcdef0123456789abc';
const TOKEN_SECRET = 'test-media-token-secret-0123456789abcdef012345';
const NOW = 1_700_000_000_000;

interface Seen {
  name: string;
  url: string;
  method: string;
  secret: string | null;
  body: unknown;
}

function fakeNamespace(
  respond: (req: Request) => Response | Promise<Response>,
  state: { status: string } | Error = { status: 'healthy' },
) {
  const seen: Seen[] = [];
  const stateCalls: string[] = [];
  const namespace = {
    getByName(name: string) {
      return {
        async fetch(req: Request) {
          seen.push({
            name,
            url: req.url,
            method: req.method,
            secret: req.headers.get('X-Media-Secret'),
            body: req.method === 'POST' ? await req.clone().json() : undefined,
          });
          return respond(req);
        },
        async getState() {
          stateCalls.push(name);
          if (state instanceof Error) throw state;
          return state;
        },
      };
    },
  } as unknown as DurableObjectNamespace<VisionMedia>;
  return { namespace, seen, stateCalls };
}

const jobs = (namespace: DurableObjectNamespace<VisionMedia>) =>
  new ContainerMediaJobs(namespace, {
    mediaSecret: SECRET,
    tokenSecret: TOKEN_SECRET,
    appOrigin: 'https://vision.example',
    clock: { now: () => NOW },
  });

describe('ContainerMediaJobs.start', () => {
  it('posts the job to a pooled container slot with the secret and a scoped token', async () => {
    const { namespace, seen } = fakeNamespace(() =>
      Response.json({ jobId: 'job-1' }, { status: 202 }),
    );
    await jobs(namespace).start({ ...job, runId: 'run-42' });

    expect(seen).toHaveLength(1);
    const call = seen[0]!;
    expect(call.name).toMatch(/^media-slot-[0-2]$/);
    expect(call.method).toBe('POST');
    expect(new URL(call.url).pathname).toBe('/jobs');
    expect(call.secret).toBe(SECRET);
    const body = call.body as Record<string, string>;
    expect(body).toMatchObject({
      jobId: 'job-1',
      versionId: 'ver1',
      sourceKey: job.sourceKey,
      outputPrefix: PREFIX,
      storageBaseUrl: 'https://vision.example',
      runId: 'run-42',
    });
    expect(Object.keys(body).sort()).toEqual(
      [
        'jobId',
        'outputPrefix',
        'runId',
        'sourceKey',
        'storageBaseUrl',
        'token',
        'versionId',
      ].sort(),
    );

    const token = body['token']!;
    // signed with the Worker-only secret, not the one the container knows
    expect(await verifyMediaToken(token, { key: job.sourceKey, method: 'GET' }, SECRET, NOW)).toBe(
      'unauthenticated',
    );
    const at = (key: string, method: 'GET' | 'PUT', now = NOW) =>
      verifyMediaToken(token, { key, method }, TOKEN_SECRET, now);
    expect(await at(job.sourceKey, 'GET')).toBe('allowed');
    expect(await at(`${PREFIX}analysis/media.json`, 'PUT')).toBe('allowed');
    expect(await at(job.sourceKey, 'PUT')).toBe('forbidden');
    expect(await at('videos/other/versions/x/a', 'GET')).toBe('forbidden');
    expect(await at(`${PREFIX}x`, 'GET', NOW + MEDIA_TOKEN_TTL_MS - 1)).toBe('allowed');
    expect(await at(`${PREFIX}x`, 'GET', NOW + MEDIA_TOKEN_TTL_MS)).toBe('unauthenticated');
  });

  it('prefers an already-warm slot and fails over to the next slot when a slot returns 409', async () => {
    const visited: string[] = [];
    const namespace = {
      getByName(name: string) {
        return {
          async getState() {
            return { status: name === 'media-slot-2' ? 'healthy' : 'stopped' };
          },
          async fetch() {
            visited.push(name);
            if (name === 'media-slot-2') {
              return Response.json({ detail: 'busy' }, { status: 409 });
            }
            return Response.json({ jobId: 'job-1' }, { status: 202 });
          },
        };
      },
    } as unknown as DurableObjectNamespace<VisionMedia>;

    await jobs(namespace).start(job);
    expect(visited[0]).toBe('media-slot-2');
    expect(visited).toHaveLength(2);
    expect(visited[1]).toMatch(/^media-slot-[01]$/);
  });

  it('maps 409 across all slots to a conflict AppError', async () => {
    const { namespace, seen } = fakeNamespace(() =>
      Response.json({ detail: 'busy' }, { status: 409 }),
    );
    const err = await jobs(namespace)
      .start(job)
      .catch((e: unknown) => e);
    expect(seen).toHaveLength(3);
    expect(err).toBeInstanceOf(AppError);
    expect((err as AppError).code).toBe('conflict');
  });

  it.each([500, 502, 503, 401, 422])(
    'maps %i to an internal error that leaks neither token nor secret',
    async (status) => {
      const { namespace, seen } = fakeNamespace(() => new Response('oops', { status }));
      const err = await jobs(namespace)
        .start(job)
        .catch((e: unknown) => e);
      expect(err).toBeInstanceOf(Error);
      expect(err).not.toBeInstanceOf(AppError);
      const token = (seen[0]!.body as { token: string }).token;
      expect(String(err)).not.toContain(token);
      expect(String(err)).not.toContain(SECRET);
      expect((err as Error).message).toContain(String(status));
    },
  );

  it('turns an unreachable container into an internal error', async () => {
    const { namespace } = fakeNamespace(() => {
      throw new Error('container is not listening');
    });
    const err = await jobs(namespace)
      .start(job)
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(Error);
    expect(err).not.toBeInstanceOf(AppError);
  });
});

describe('ContainerMediaJobs.status', () => {
  const statusCall = (
    res: () => Response | Promise<Response>,
    state?: { status: string } | Error,
  ) => {
    const fake = fakeNamespace(res, state);
    return { ...fake, result: jobs(fake.namespace).status('job-1') };
  };

  it('gets the job from the pooled containers with the secret', async () => {
    const { seen, result } = statusCall(() =>
      Response.json({ state: 'running', phase: 'transcode' }),
    );
    expect(await result).toEqual({ state: 'running', phase: 'transcode' });
    expect(seen[0]).toMatchObject({ method: 'GET', secret: SECRET });
    expect(seen[0]!.name).toMatch(/^media-slot-[0-2]$/);
    expect(new URL(seen[0]!.url).pathname).toBe('/jobs/job-1');
  });

  it('passes done and failed (with the error) through', async () => {
    expect(await statusCall(() => Response.json({ state: 'done', phase: 'done' })).result).toEqual({
      state: 'done',
      phase: 'done',
    });
    expect(
      await statusCall(() =>
        Response.json({ state: 'failed', phase: 'probe', error: 'not a video' }),
      ).result,
    ).toEqual({ state: 'failed', phase: 'probe', error: 'not a video' });
  });

  it('passes the containers own unknown through', async () => {
    expect(await statusCall(() => Response.json({ state: 'unknown' })).result).toEqual({
      state: 'unknown',
    });
  });

  it.each(['stopped', 'stopping'])(
    'is unknown without waking a container that is %s',
    async (status) => {
      const { seen, stateCalls, result } = statusCall(() => Response.json({ state: 'done' }), {
        status,
      });
      expect(await result).toEqual({ state: 'unknown' });
      expect([...stateCalls].sort()).toEqual(['media-slot-0', 'media-slot-1', 'media-slot-2']);
      expect(seen).toEqual([]);
    },
  );

  it('is unknown when the container is unreachable or errors', async () => {
    expect(
      await statusCall(() => {
        throw new Error('not listening');
      }).result,
    ).toEqual({ state: 'unknown' });
    expect(await statusCall(() => new Response('x', { status: 503 })).result).toEqual({
      state: 'unknown',
    });
    expect(await statusCall(() => new Response('x', { status: 500 })).result).toEqual({
      state: 'unknown',
    });
    expect(await statusCall(() => Response.json({}), new Error('no instance')).result).toEqual({
      state: 'unknown',
    });
  });

  it('is unknown for a response that is not a job status', async () => {
    expect(await statusCall(() => new Response('<html>', { status: 200 })).result).toEqual({
      state: 'unknown',
    });
    expect(await statusCall(() => Response.json({ state: 'exploded' })).result).toEqual({
      state: 'unknown',
    });
  });

  it('surfaces a rejected secret as an internal error instead of hiding it as unknown', async () => {
    await expect(statusCall(() => new Response('x', { status: 401 })).result).rejects.toThrow(
      /401/,
    );
  });

  it('prefers done > running > failed across pooled slots so a retry is not shadowed by an older failure', async () => {
    const bySlot = (responses: Record<string, Record<string, string>>) =>
      ({
        getByName(name: string) {
          return {
            async getState() {
              return { status: 'healthy' };
            },
            async fetch() {
              return Response.json(responses[name] ?? { state: 'unknown' });
            },
          };
        },
      }) as unknown as DurableObjectNamespace<VisionMedia>;

    // Stale failure on slot-0 must not shadow an active retry on slot-1.
    expect(
      await jobs(
        bySlot({
          'media-slot-0': { state: 'failed', phase: 'probe', error: 'old failure' },
          'media-slot-1': { state: 'running', phase: 'transcode' },
          'media-slot-2': { state: 'unknown' },
        }),
      ).status('job-1'),
    ).toEqual({ state: 'running', phase: 'transcode' });

    // Completed retry on slot-2 must beat stale failure on slot-0 and running on slot-1.
    expect(
      await jobs(
        bySlot({
          'media-slot-0': { state: 'failed', phase: 'probe', error: 'old failure' },
          'media-slot-1': { state: 'running', phase: 'ocr' },
          'media-slot-2': { state: 'done', phase: 'done' },
        }),
      ).status('job-1'),
    ).toEqual({ state: 'done', phase: 'done' });
  });
});
