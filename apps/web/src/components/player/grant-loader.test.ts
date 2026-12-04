import { SEARCH_PER_MINUTE } from '@vision/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '@/lib/api';
import {
  GRANT_REFRESH_CLOSED,
  GrantManager,
  createGrantLoader,
  refreshDelayMs,
  swapGrant,
  type Grant,
  type LoaderLike,
} from './grant-loader';

const NOW = 1_800_000_000_000;
const grantOf = (name: string, ttlMs: number, at = Date.now()): Grant => ({
  grant: name,
  exp: at + ttlMs,
  base: `/api/play/${name}/`,
});

/** Highest count the fixed-window limiter would record for hits at `times`. */
function fixedWindowPeak(times: number[], windowMs: number): number {
  let peak = 0;
  let windowStart = times[0] ?? 0;
  let count = 0;
  for (const at of times) {
    if (at - windowStart >= windowMs) {
      windowStart = at;
      count = 0;
    }
    count += 1;
    peak = Math.max(peak, count);
  }
  return peak;
}

describe('swapGrant', () => {
  it('replaces the grant path segment and keeps the rest of the URL', () => {
    expect(swapGrant('/api/play/old.sig/480p/seg_00001.ts', 'new.sig')).toBe(
      '/api/play/new.sig/480p/seg_00001.ts',
    );
    expect(swapGrant('https://localhost:8788/api/play/old/master.m3u8?x=1', 'n')).toBe(
      'https://localhost:8788/api/play/n/master.m3u8?x=1',
    );
  });

  it('leaves URLs that are not playback URLs alone', () => {
    expect(swapGrant('/api/me', 'new')).toBe('/api/me');
  });
});

describe('refreshDelayMs', () => {
  it('refreshes 60 s before expiry for a normal grant', () => {
    expect(refreshDelayMs(NOW + 300_000, NOW)).toBe(240_000);
  });

  it('refreshes 25% of the lifetime before expiry when the grant lives under two minutes', () => {
    expect(refreshDelayMs(NOW + 10_000, NOW)).toBe(7_500);
    expect(refreshDelayMs(NOW + 100_000, NOW)).toBe(75_000);
  });

  it('never returns a negative or hot-loop delay for a grant that is already late', () => {
    expect(refreshDelayMs(NOW - 5_000, NOW)).toBeGreaterThanOrEqual(1_000);
  });
});

describe('GrantManager', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
  });
  afterEach(() => vi.useRealTimers());

  const make = (ttlMs: number) => {
    let n = 0;
    const getGrant = vi.fn(async () => grantOf(`g${++n}`, ttlMs));
    const manager = new GrantManager({ getGrant });
    return { manager, getGrant };
  };

  it('rewrites playback URLs to the current grant', async () => {
    const { manager } = make(300_000);
    await manager.start();
    expect(manager.rewrite('/api/play/stale/720p/seg_00002.ts')).toBe(
      '/api/play/g1/720p/seg_00002.ts',
    );
  });

  it('schedules the refresh at exp - 60 s and swaps the grant', async () => {
    const { manager, getGrant } = make(300_000);
    await manager.start();
    expect(getGrant).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(239_000);
    expect(getGrant).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(getGrant).toHaveBeenCalledTimes(2);
    expect(manager.current.grant).toBe('g2');

    // ... and keeps refreshing, 60 s ahead each time.
    await vi.advanceTimersByTimeAsync(240_000);
    expect(getGrant).toHaveBeenCalledTimes(3);
    manager.destroy();
  });

  it('schedules the refresh at exp - 25% for a short grant', async () => {
    const { manager, getGrant } = make(10_000);
    await manager.start();
    await vi.advanceTimersByTimeAsync(7_400);
    expect(getGrant).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(100);
    expect(getGrant).toHaveBeenCalledTimes(2);
    manager.destroy();
  });

  it('mints 31 grants in a 2-hour playback, one per minute at most, under the search budget', async () => {
    const twoHours = 2 * 60 * 60 * 1000;
    const times: number[] = [];
    const getGrant = vi.fn(async () => {
      const at = Date.now();
      times.push(at);
      return { ...grantOf(`g${times.length}`, 300_000, at), now: at };
    });
    const manager = new GrantManager({ getGrant });
    await manager.start();
    await vi.advanceTimersByTimeAsync(twoHours);
    manager.destroy();

    // Production TTL is 300s. The player refreshes 60s early, so a new grant is minted every 240s.
    // Advancing exactly two hours also fires the refresh scheduled on the two-hour mark.
    expect(refreshDelayMs(300_000, 0)).toBe(240_000);
    expect(times).toHaveLength(31);
    expect(times.slice(1).map((at, i) => at - times[i]!)).toEqual(Array(30).fill(240_000));
    expect(fixedWindowPeak(times, 60_000)).toBe(1);
    expect(31).toBeLessThan(SEARCH_PER_MINUTE);
  });

  it('mints one native grant for a 2-hour video and does not refresh it', async () => {
    const getGrant = vi.fn(async () => grantOf('native', 4 * 60 * 60 * 1000));
    const manager = new GrantManager({ getGrant }, { native: true });
    await manager.start();
    await vi.advanceTimersByTimeAsync(2 * 60 * 60 * 1000);
    expect(getGrant).toHaveBeenCalledTimes(1);
    expect(getGrant).toHaveBeenCalledWith({ native: true });
    manager.destroy();
  });

  it('shares one request between concurrent refreshes', async () => {
    const { manager, getGrant } = make(300_000);
    await manager.start();
    const [a, b] = await Promise.all([manager.refresh(), manager.refresh()]);
    expect(getGrant).toHaveBeenCalledTimes(2);
    expect(a).toBe(b);
    manager.destroy();
  });

  it('does not refresh again for a request that failed with an already replaced grant', async () => {
    const { manager, getGrant } = make(300_000);
    await manager.start();
    await manager.refresh('g1');
    expect(getGrant).toHaveBeenCalledTimes(2);
    const again = await manager.refresh('g1');
    expect(getGrant).toHaveBeenCalledTimes(2);
    expect(again.grant).toBe('g2');
    manager.destroy();
  });

  it('retries a failed scheduled refresh before the grant runs out', async () => {
    let calls = 0;
    const getGrant = vi.fn(async () => {
      calls += 1;
      if (calls === 2) throw new Error('offline');
      return grantOf(`g${calls}`, 100_000);
    });
    const manager = new GrantManager({ getGrant });
    await manager.start();
    await vi.advanceTimersByTimeAsync(75_000);
    expect(getGrant).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(getGrant).toHaveBeenCalledTimes(3);
    expect(manager.current.grant).toBe('g3');
    manager.destroy();
  });

  it.each([
    ['ahead', 10 * 60_000],
    ['behind', -10 * 60_000],
  ])('schedules from the server clock when the device clock is 10 minutes %s', async (_n, skew) => {
    const serverNow = Date.now();
    vi.setSystemTime(serverNow + skew);
    let n = 0;
    const getGrant = vi.fn(async () => ({
      grant: `g${++n}`,
      exp: serverNow + 300_000,
      now: serverNow,
      base: '/api/play/x/',
    }));
    const manager = new GrantManager({ getGrant });
    await manager.start();
    await vi.advanceTimersByTimeAsync(239_000);
    expect(getGrant).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(getGrant).toHaveBeenCalledTimes(2);
    manager.destroy();
  });

  it('backs off 5 s, 10 s, 20 s ... up to 60 s for grants that arrive already expired', async () => {
    const getGrant = vi.fn(async () => ({
      grant: 'late',
      exp: Date.now() - 1,
      now: Date.now(),
      base: '/api/play/late/',
    }));
    const manager = new GrantManager({ getGrant });
    await manager.start();
    const gaps = [5_000, 10_000, 20_000, 40_000, 60_000, 60_000];
    for (const gap of gaps) {
      const before = getGrant.mock.calls.length;
      await vi.advanceTimersByTimeAsync(gap - 1);
      expect(getGrant.mock.calls.length).toBe(before);
      await vi.advanceTimersByTimeAsync(1);
      expect(getGrant.mock.calls.length).toBe(before + 1);
    }
    manager.destroy();
  });

  it('stops its timer when destroyed', async () => {
    const { manager, getGrant } = make(10_000);
    await manager.start();
    manager.destroy();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(getGrant).toHaveBeenCalledTimes(1);
  });

  it('does not schedule anything for a native grant (it outlives the video)', async () => {
    const getGrant = vi.fn(async () => grantOf('long', 7_200_000));
    const manager = new GrantManager({ getGrant }, { native: true });
    await manager.start();
    await vi.advanceTimersByTimeAsync(3_600_000);
    expect(getGrant).toHaveBeenCalledTimes(1);
  });
});

/** A stand-in for hls.js's default loader that answers from a script of status codes. */
function scriptedLoader(script: (url: string, call: number) => number) {
  const urls: string[] = [];
  class Fake implements LoaderLike {
    stats = { loading: { start: 0 } };
    context: { url: string } | null = null;
    load(
      context: { url: string },
      _config: unknown,
      callbacks: {
        onSuccess: (r: { url: string; data: string }, s: unknown, c: { url: string }) => void;
        onError: (e: { code: number; text: string }, c: { url: string }) => void;
      },
    ) {
      this.context = context;
      urls.push(context.url);
      const code = script(context.url, urls.length);
      queueMicrotask(() =>
        code === 200
          ? callbacks.onSuccess({ url: context.url, data: 'ok' }, this.stats, context)
          : callbacks.onError({ code, text: 'status' }, context),
      );
    }
    abort() {}
    destroy() {}
  }
  return { Fake, urls };
}

describe('grant loader', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
  });
  afterEach(() => vi.useRealTimers());

  async function setup(script: (url: string, call: number) => number) {
    let n = 0;
    const getGrant = vi.fn(async () => grantOf(`g${++n}`, 300_000));
    const manager = new GrantManager({ getGrant });
    await manager.start();
    const { Fake, urls } = scriptedLoader(script);
    const Loader = createGrantLoader(manager, Fake);
    const callbacks = { onSuccess: vi.fn(), onError: vi.fn(), onTimeout: vi.fn() };
    const loader = new Loader({});
    return { manager, getGrant, urls, loader, callbacks };
  }

  it('points every request at the current grant', async () => {
    const { loader, callbacks, urls, manager } = await setup(() => 200);
    loader.load({ url: '/api/play/old/480p/seg_00000.ts' }, {}, callbacks);
    await vi.advanceTimersByTimeAsync(0);
    expect(urls).toEqual(['/api/play/g1/480p/seg_00000.ts']);
    expect(callbacks.onSuccess).toHaveBeenCalledTimes(1);
    manager.destroy();
  });

  it('on a 403 refreshes the grant once and retries the request with it', async () => {
    const { loader, callbacks, urls, getGrant, manager } = await setup((url) =>
      url.includes('/g1/') ? 403 : 200,
    );
    loader.load({ url: '/api/play/g1/480p/seg_00003.ts' }, {}, callbacks);
    await vi.advanceTimersByTimeAsync(0);
    expect(getGrant).toHaveBeenCalledTimes(2);
    expect(urls).toEqual(['/api/play/g1/480p/seg_00003.ts', '/api/play/g2/480p/seg_00003.ts']);
    expect(callbacks.onSuccess).toHaveBeenCalledTimes(1);
    expect(callbacks.onError).not.toHaveBeenCalled();
    manager.destroy();
  });

  it('gives up after the one retry and reports the error', async () => {
    const { loader, callbacks, urls, manager } = await setup(() => 403);
    loader.load({ url: '/api/play/g1/480p/seg_00003.ts' }, {}, callbacks);
    await vi.advanceTimersByTimeAsync(0);
    expect(urls).toHaveLength(2);
    expect(callbacks.onError).toHaveBeenCalledTimes(1);
    expect(callbacks.onError.mock.calls[0]?.[0]).toMatchObject({
      code: 403,
      text: 'playback-blocked',
    });
    manager.destroy();
  });

  it('passes other errors straight through without refreshing', async () => {
    const { loader, callbacks, urls, getGrant, manager } = await setup(() => 404);
    loader.load({ url: '/api/play/g1/480p/seg_00003.ts' }, {}, callbacks);
    await vi.advanceTimersByTimeAsync(0);
    expect(urls).toHaveLength(1);
    expect(getGrant).toHaveBeenCalledTimes(1);
    expect(callbacks.onError).toHaveBeenCalledTimes(1);
    manager.destroy();
  });

  it('reports a closed refresh when the replacement grant is refused', async () => {
    let n = 0;
    const getGrant = vi.fn(async () => {
      n += 1;
      if (n > 1) throw new ApiError(404, 'not_found', 'Video not found');
      return grantOf('g1', 300_000);
    });
    const manager = new GrantManager({ getGrant });
    await manager.start();
    const { Fake } = scriptedLoader(() => 403);
    const loader = new (createGrantLoader(manager, Fake))({});
    const callbacks = { onSuccess: vi.fn(), onError: vi.fn(), onTimeout: vi.fn() };
    loader.load({ url: '/api/play/g1/480p/seg_00003.ts' }, {}, callbacks);
    await vi.advanceTimersByTimeAsync(0);
    expect(callbacks.onSuccess).not.toHaveBeenCalled();
    expect(callbacks.onError).toHaveBeenCalledTimes(1);
    expect(callbacks.onError.mock.calls[0]?.[0]).toEqual({
      code: 404,
      text: GRANT_REFRESH_CLOSED,
    });
    manager.destroy();
  });

  it('reports the original error when the refresh itself fails', async () => {
    let n = 0;
    const getGrant = vi.fn(async () => {
      n += 1;
      if (n > 1) throw new Error('offline');
      return grantOf('g1', 300_000);
    });
    const manager = new GrantManager({ getGrant });
    await manager.start();
    const { Fake } = scriptedLoader(() => 403);
    const loader = new (createGrantLoader(manager, Fake))({});
    const callbacks = { onSuccess: vi.fn(), onError: vi.fn(), onTimeout: vi.fn() };
    loader.load({ url: '/api/play/g1/480p/seg_00003.ts' }, {}, callbacks);
    await vi.advanceTimersByTimeAsync(0);
    expect(callbacks.onError).toHaveBeenCalledTimes(1);
    manager.destroy();
  });

  it('does not retry a request that was aborted while the grant was refreshing', async () => {
    const { loader, callbacks, urls, manager } = await setup((url) =>
      url.includes('/g1/') ? 403 : 200,
    );
    loader.load({ url: '/api/play/g1/480p/seg_00003.ts' }, {}, callbacks);
    loader.abort();
    await vi.advanceTimersByTimeAsync(0);
    expect(urls).toHaveLength(1);
    expect(callbacks.onSuccess).not.toHaveBeenCalled();
    manager.destroy();
  });
});
