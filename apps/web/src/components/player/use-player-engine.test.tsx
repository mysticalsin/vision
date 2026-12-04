import { act, render, renderHook } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { GRANT_REFRESH_CLOSED, PLAYBACK_BLOCKED, type Grant } from './grant-loader';
import { VisionPlayer } from './VisionPlayer';
import { usePlayheadWatchdog } from './use-playhead-watchdog';
import { usePlayerEngine } from './use-player-engine';

interface ResumeHold {
  cancelled: boolean;
  pending: boolean;
}

interface Frag {
  sn: number | 'initSegment';
  type?: string;
}

interface HlsConfig {
  startPosition: number;
  maxBufferLength: number;
  maxMaxBufferLength: number;
  maxBufferSize: number;
  maxBufferHole?: number;
}

interface FakeHls {
  config: HlsConfig;
  levels: { bitrate: number; maxBitrate?: number }[];
  loadLevel: number;
  emit: (event: string, data?: unknown) => void;
}

const gate = vi.hoisted(() => ({
  hls: true,
  instances: [] as FakeHls[],
}));

vi.mock('hls.js', () => {
  class FakeHls {
    static isSupported() {
      return gate.hls;
    }
    static Events = {
      FRAG_LOADING: 'hlsFragLoading',
      FRAG_LOADED: 'hlsFragLoaded',
      FRAG_BUFFERED: 'hlsFragBuffered',
      FRAG_LOAD_EMERGENCY_ABORTED: 'hlsFragAborted',
      MANIFEST_PARSED: 'hlsManifestParsed',
      LEVEL_SWITCHED: 'hlsLevelSwitched',
      ERROR: 'hlsError',
    };
    static ErrorTypes = { MEDIA_ERROR: 'mediaError', NETWORK_ERROR: 'networkError' };
    static DefaultConfig = { loader: class Loader {} };
    config: HlsConfig;
    levels: { bitrate: number; maxBitrate?: number }[] = [];
    loadLevel = 0;
    private handlers = new Map<string, ((event: string, data: unknown) => void)[]>();
    constructor(config: Partial<HlsConfig> = {}) {
      this.config = {
        startPosition: -1,
        maxBufferLength: 30,
        maxMaxBufferLength: 600,
        maxBufferSize: 60_000_000,
        ...config,
      };
      gate.instances.push(this as unknown as (typeof gate.instances)[number]);
    }
    on(event: string, cb: (event: string, data: unknown) => void) {
      const list = this.handlers.get(event) ?? [];
      list.push(cb);
      this.handlers.set(event, list);
    }
    emit(event: string, data?: unknown) {
      for (const cb of this.handlers.get(event) ?? []) cb(event, data);
    }
    attachMedia() {}
    loadSource() {}
    destroy() {}
    stopLoad() {}
    recoverMediaError() {}
  }
  return { default: FakeHls };
});

const grant: Grant = {
  grant: 'g',
  exp: Date.now() + 600_000,
  now: Date.now(),
  base: 'https://example.test/api/play/g/',
};

interface Media {
  currentTime: number;
  readyState: number;
  seeking: boolean;
  duration: number;
  buffered: Array<[number, number]>;
  canPlayNative: boolean;
}

function installMedia(el: HTMLVideoElement, media: Media) {
  for (const key of ['readyState', 'seeking', 'duration'] as const) {
    Object.defineProperty(el, key, {
      configurable: true,
      get: () => media[key],
    });
  }
  Object.defineProperty(el, 'currentTime', {
    configurable: true,
    get: () => media.currentTime,
    set: (value: number) => {
      media.currentTime = value;
    },
  });
  Object.defineProperty(el, 'buffered', {
    configurable: true,
    get: () => ({
      length: media.buffered.length,
      start: (i: number) => media.buffered[i]?.[0] ?? 0,
      end: (i: number) => media.buffered[i]?.[1] ?? 0,
    }),
  });
  el.canPlayType = () => (media.canPlayNative ? 'maybe' : '');
  return media;
}

function deferredGrant() {
  let resolve: (value: Grant) => void = () => undefined;
  const source = {
    getGrant: () =>
      new Promise<Grant>((done) => {
        resolve = done;
      }),
  };
  return { source, resolve: () => resolve(grant) };
}

const silence = () => vi.spyOn(console, 'warn').mockImplementation(() => undefined);

describe('usePlayerEngine resume wiring', () => {
  beforeEach(() => {
    gate.hls = true;
    gate.instances = [];
    silence();
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('leaves a far seek pending so the watchdog does not snap it back to the start', async () => {
    vi.useFakeTimers();
    try {
      const el = document.createElement('video');
      const media = installMedia(el, {
        currentTime: 0,
        readyState: 1,
        seeking: false,
        duration: 1_200,
        buffered: [[0, 96]],
        canPlayNative: false,
      });
      let paused = false;
      Object.defineProperty(el, 'paused', { configurable: true, get: () => paused });
      Object.defineProperty(el, 'ended', { configurable: true, get: () => false });
      el.pause = () => {
        paused = true;
      };
      el.play = () => {
        paused = false;
        return Promise.resolve();
      };
      const video = { current: el };
      const { source, resolve } = deferredGrant();
      const hold: { current: ResumeHold } = { current: { cancelled: false, pending: false } };
      const view = renderHook(() => {
        usePlayheadWatchdog(video, hold);
        return usePlayerEngine(video, source, 700_000, 'a', hold);
      });
      await act(async () => {
        resolve();
      });
      const hls = gate.instances[0];
      hls?.levels.push({ bitrate: 5_000_000 });
      hls?.emit('hlsFragLoaded', { frag: { sn: 0, type: 'main' } });
      expect(media.currentTime).toBe(700);
      expect(hold.current.pending).toBe(true);
      media.currentTime = 0.3;
      media.seeking = true;
      media.readyState = 4;
      await act(async () => {
        vi.advanceTimersByTime(3_000);
      });
      expect(media.currentTime).toBe(0.3);
      expect(hold.current.pending).toBe(true);
      view.unmount();
    } finally {
      vi.useRealTimers();
    }
  });

  it('assigns currentTime when a start past the forward horizon is idle', async () => {
    const el = document.createElement('video');
    const media = installMedia(el, {
      currentTime: 0,
      readyState: 1,
      seeking: false,
      duration: 1_200,
      buffered: [[0, 96]],
      canPlayNative: false,
    });
    const video = { current: el };
    const { source, resolve } = deferredGrant();
    const view = renderHook(() => usePlayerEngine(video, source, 700_000));
    await act(async () => {
      resolve();
    });
    const hls = gate.instances[0];
    expect(hls?.config.startPosition).toBe(-1);
    hls?.levels.push({ bitrate: 5_000_000 });
    hls?.emit('hlsFragLoading', { frag: { sn: 0, type: 'main' } });
    expect(media.currentTime).toBe(0);
    hls?.emit('hlsFragLoaded', { frag: { sn: 0, type: 'main' } });
    expect(media.currentTime).toBe(700);
    view.unmount();
  });

  it('sets maxBufferHole so a 0.2s ladder gap is crossed', async () => {
    const el = document.createElement('video');
    installMedia(el, {
      currentTime: 0,
      readyState: 1,
      seeking: false,
      duration: 120,
      buffered: [[0, 5]],
      canPlayNative: false,
    });
    const video = { current: el };
    const { source, resolve } = deferredGrant();
    const view = renderHook(() => usePlayerEngine(video, source, 0));
    await act(async () => {
      resolve();
    });
    const hls = gate.instances[0];
    expect(hls?.config.maxBufferHole).toBe(0.5);
    view.unmount();
  });

  it('sizes the forward horizon from maxBitrate, as hls.js does', async () => {
    const el = document.createElement('video');
    const media = installMedia(el, {
      currentTime: 0,
      readyState: 1,
      seeking: false,
      duration: 120,
      buffered: [[0, 5]],
      canPlayNative: false,
    });
    const video = { current: el };
    const { source, resolve } = deferredGrant();
    const view = renderHook(() => usePlayerEngine(video, source, 50_000));
    await act(async () => {
      resolve();
    });
    const hls = gate.instances[0];
    // Playlist bandwidth would leave 50s inside a 96s horizon. The peak bitrate is what
    // hls.js uses, and that peak stops the forward buffer at the 30s floor.
    hls?.levels.push({ bitrate: 5_000_000, maxBitrate: 50_000_000 });
    hls?.emit('hlsFragLoaded', { frag: { sn: 0, type: 'main' } });
    expect(media.currentTime).toBe(50);
    view.unmount();
  });

  it('uses the live forward-buffer config, not the copied 30s floor', async () => {
    const el = document.createElement('video');
    const media = installMedia(el, {
      currentTime: 0,
      readyState: 1,
      seeking: false,
      duration: 120,
      buffered: [[0, 5]],
      canPlayNative: false,
    });
    const video = { current: el };
    const { source, resolve } = deferredGrant();
    const view = renderHook(() => usePlayerEngine(video, source, 20_000));
    await act(async () => {
      resolve();
    });
    const hls = gate.instances[0];
    if (!hls) throw new Error('missing hls');
    hls.config.maxBufferLength = 10;
    hls.levels = [{ bitrate: 50_000_000 }];
    hls.emit('hlsFragLoaded', { frag: { sn: 0, type: 'main' } });
    expect(media.currentTime).toBe(20);
    view.unmount();
  });

  it('keeps an audio fragment in flight after the main fragment with the same sn finishes', async () => {
    const el = document.createElement('video');
    const media = installMedia(el, {
      currentTime: 0,
      readyState: 1,
      seeking: false,
      duration: 1_200,
      buffered: [[0, 96]],
      canPlayNative: false,
    });
    const video = { current: el };
    const { source, resolve } = deferredGrant();
    const view = renderHook(() => usePlayerEngine(video, source, 700_000));
    await act(async () => {
      resolve();
    });
    const hls = gate.instances[0];
    hls?.levels.push({ bitrate: 5_000_000 });
    const main: Frag = { sn: 0, type: 'main' };
    const audio: Frag = { sn: 0, type: 'audio' };
    hls?.emit('hlsFragLoading', { frag: main });
    hls?.emit('hlsFragLoading', { frag: audio });
    hls?.emit('hlsFragLoaded', { frag: main });
    expect(media.currentTime).toBe(0);
    hls?.emit('hlsFragLoaded', { frag: audio });
    expect(media.currentTime).toBe(700);
    view.unmount();
  });

  it('keeps one level in flight after the same type and sequence on another level finishes', async () => {
    const el = document.createElement('video');
    const media = installMedia(el, {
      currentTime: 0,
      readyState: 1,
      seeking: false,
      duration: 1_200,
      buffered: [[0, 96]],
      canPlayNative: false,
    });
    const video = { current: el };
    const { source, resolve } = deferredGrant();
    const view = renderHook(() => usePlayerEngine(video, source, 700_000));
    await act(async () => {
      resolve();
    });
    const hls = gate.instances[0];
    hls?.levels.push({ bitrate: 5_000_000 });
    hls?.emit('hlsFragLoading', { frag: { sn: 0, type: 'main', level: 0 } });
    hls?.emit('hlsFragLoading', { frag: { sn: 0, type: 'main', level: 1 } });
    hls?.emit('hlsFragLoaded', { frag: { sn: 0, type: 'main', level: 0 } });
    expect(media.currentTime).toBe(0);
    hls?.emit('hlsFragLoaded', { frag: { sn: 0, type: 'main', level: 1 } });
    expect(media.currentTime).toBe(700);
    view.unmount();
  });

  it('stops on a 403 that remains after the grant is refreshed', async () => {
    const el = document.createElement('video');
    installMedia(el, {
      currentTime: 0,
      readyState: 1,
      seeking: false,
      duration: 10,
      buffered: [],
      canPlayNative: false,
    });
    const video = { current: el };
    const { source, resolve } = deferredGrant();
    const view = renderHook(() => usePlayerEngine(video, source, 0));
    await act(async () => {
      resolve();
    });
    const hls = gate.instances[0];
    await act(async () => {
      hls?.emit('hlsError', {
        fatal: false,
        type: 'networkError',
        response: { code: 403, text: PLAYBACK_BLOCKED },
      });
    });
    expect(view.result.current.phase).toBe('error');
    expect(view.result.current.error).toBe('blocked');
    view.unmount();
  });

  it('leaves a non-fatal 403 alone when the grant has not been ruled out', async () => {
    const el = document.createElement('video');
    const media = installMedia(el, {
      currentTime: 0,
      readyState: 1,
      seeking: false,
      duration: 1_200,
      buffered: [[0, 96]],
      canPlayNative: false,
    });
    const video = { current: el };
    const { source, resolve } = deferredGrant();
    const view = renderHook(() => usePlayerEngine(video, source, 700_000));
    await act(async () => {
      resolve();
    });
    const hls = gate.instances[0];
    hls?.levels.push({ bitrate: 5_000_000 });
    hls?.emit('hlsFragLoading', { frag: { sn: 0, type: 'main' } });
    hls?.emit('hlsError', {
      fatal: false,
      type: 'networkError',
      response: { code: 403, text: 'Forbidden' },
      frag: { sn: 0, type: 'main' },
    });
    expect(view.result.current.phase).toBe('loading');
    expect(media.currentTime).toBe(700);
    view.unmount();
  });

  it('places the playhead again after a non-fatal fragment error', async () => {
    const el = document.createElement('video');
    const media = installMedia(el, {
      currentTime: 0,
      readyState: 1,
      seeking: false,
      duration: 1_200,
      buffered: [[0, 96]],
      canPlayNative: false,
    });
    const video = { current: el };
    const { source, resolve } = deferredGrant();
    const view = renderHook(() => usePlayerEngine(video, source, 700_000));
    await act(async () => {
      resolve();
    });
    const hls = gate.instances[0];
    hls?.levels.push({ bitrate: 5_000_000 });
    hls?.emit('hlsFragLoading', { frag: { sn: 0, type: 'main' } });
    hls?.emit('hlsError', { fatal: false, type: 'other', frag: { sn: 0, type: 'main' } });
    expect(media.currentTime).toBe(700);
    view.unmount();
  });

  it('shows the video as unavailable when a replacement grant is refused', async () => {
    const el = document.createElement('video');
    installMedia(el, {
      currentTime: 5,
      readyState: 2,
      seeking: false,
      duration: 9,
      buffered: [[0, 6]],
      canPlayNative: false,
    });
    const video = { current: el };
    const { source, resolve } = deferredGrant();
    const view = renderHook(() => usePlayerEngine(video, source));
    await act(async () => {
      resolve();
    });
    const hls = gate.instances[0];
    await act(async () => {
      hls?.emit('hlsError', {
        fatal: false,
        type: 'networkError',
        response: { code: 404, text: GRANT_REFRESH_CLOSED },
      });
    });
    expect(view.result.current.phase).toBe('error');
    expect(view.result.current.error).toBe('unavailable');
    view.unmount();
  });

  it('keeps a recoverable fragment error from ending playback', async () => {
    const el = document.createElement('video');
    installMedia(el, {
      currentTime: 5,
      readyState: 2,
      seeking: false,
      duration: 9,
      buffered: [[0, 6]],
      canPlayNative: false,
    });
    const video = { current: el };
    const { source, resolve } = deferredGrant();
    const view = renderHook(() => usePlayerEngine(video, source));
    await act(async () => {
      resolve();
    });
    const hls = gate.instances[0];
    await act(async () => {
      hls?.emit('hlsManifestParsed', { levels: [] });
      hls?.emit('hlsError', {
        fatal: false,
        type: 'networkError',
        response: { code: 403, text: 'Forbidden' },
      });
    });
    expect(view.result.current.phase).toBe('ready');
    expect(view.result.current.error).toBeNull();
    view.unmount();
  });

  it('clears a pending resume when the grant fails', async () => {
    const el = document.createElement('video');
    installMedia(el, {
      currentTime: 0,
      readyState: 0,
      seeking: false,
      duration: 120,
      buffered: [],
      canPlayNative: false,
    });
    const video = { current: el };
    const hold: { current: ResumeHold } = { current: { cancelled: false, pending: false } };
    const source = { getGrant: () => Promise.reject(new Error('no grant')) };
    const view = renderHook(() => usePlayerEngine(video, source, 30_000, 'a', hold));
    await act(async () => {
      await Promise.resolve();
    });
    expect(view.result.current.error).toBe('network');
    expect(hold.current.pending).toBe(false);
    view.unmount();
  });

  it('seeks to the end of a 45s video when ?t= is 60s', async () => {
    const el = document.createElement('video');
    const media = installMedia(el, {
      currentTime: 0,
      readyState: 1,
      seeking: false,
      duration: 45,
      buffered: [[0, 44.8]],
      canPlayNative: false,
    });
    const video = { current: el };
    const { source, resolve } = deferredGrant();
    const view = renderHook(() => usePlayerEngine(video, source, 60_000));
    await act(async () => {
      resolve();
    });
    const hls = gate.instances[0];
    hls?.levels.push({ bitrate: 5_000_000 });
    hls?.emit('hlsFragLoaded', { frag: { sn: 0, type: 'main' } });
    expect(media.currentTime).toBe(45);
    view.unmount();
  });
});

describe('VisionPlayer chapter seek during a pending resume', () => {
  beforeEach(() => {
    gate.hls = true;
    gate.instances = [];
    silence();
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('does not let the resume overwrite a chapter click', async () => {
    const { source, resolve } = deferredGrant();
    const view = render(
      <VisionPlayer
        source={source}
        startAtMs={700_000}
        chapters={[{ startMs: 40_000, title: 'Middle' }]}
      />,
    );
    const video = view.container.querySelector('video');
    if (!video) throw new Error('missing video');
    const media = installMedia(video, {
      currentTime: 0,
      readyState: 1,
      seeking: false,
      duration: 1_200,
      buffered: [[0, 96]],
      canPlayNative: false,
    });
    await act(async () => {
      resolve();
    });
    const hls = gate.instances[0];
    hls?.levels.push({ bitrate: 5_000_000 });
    await act(async () => {
      hls?.emit('hlsManifestParsed', { levels: [{ bitrate: 5_000_000, height: 1080 }] });
    });
    hls?.emit('hlsFragLoading', { frag: { sn: 0, type: 'main' } });
    const user = userEvent.setup();
    await user.click(view.getByRole('button', { name: 'Chapters' }));
    await user.click(view.getByRole('menuitem', { name: /Middle/ }));
    expect(media.currentTime).toBe(40);
    hls?.emit('hlsFragLoaded', { frag: { sn: 0, type: 'main' } });
    hls?.emit('hlsFragBuffered', {});
    expect(media.currentTime).toBe(40);
    view.unmount();
  });
});

describe('resume pending is released when playback cannot continue', () => {
  beforeEach(() => {
    gate.hls = false;
    gate.instances = [];
    silence();
  });
  afterEach(() => {
    gate.hls = true;
    vi.restoreAllMocks();
  });

  it('clears a pending resume when the browser cannot play HLS', async () => {
    const el = document.createElement('video');
    installMedia(el, {
      currentTime: 0,
      readyState: 0,
      seeking: false,
      duration: 120,
      buffered: [],
      canPlayNative: false,
    });
    const video = { current: el };
    const hold: { current: ResumeHold } = { current: { cancelled: false, pending: false } };
    const { source } = deferredGrant();
    const view = renderHook(() => usePlayerEngine(video, source, 30_000, 'a', hold));
    expect(view.result.current.error).toBe('unsupported');
    expect(hold.current.pending).toBe(false);
    view.unmount();
  });
});

describe('native HLS resume', () => {
  beforeEach(() => {
    gate.hls = false;
    gate.instances = [];
    silence();
  });
  afterEach(() => {
    gate.hls = true;
    vi.restoreAllMocks();
  });

  it('drops the metadata listener when the video is swapped', async () => {
    const el = document.createElement('video');
    const media = installMedia(el, {
      currentTime: 0,
      readyState: 0,
      seeking: false,
      duration: 120,
      buffered: [],
      canPlayNative: true,
    });
    const video = { current: el };
    const { source, resolve } = deferredGrant();
    const hold: { current: ResumeHold } = { current: { cancelled: false, pending: false } };
    const view = renderHook(
      ({ key }: { key: string }) => usePlayerEngine(video, source, 30_000, key, hold),
      { initialProps: { key: 'a' } },
    );
    await act(async () => {
      resolve();
    });
    view.rerender({ key: 'b' });
    el.dispatchEvent(new Event('loadedmetadata'));
    expect(media.currentTime).toBe(0);
    view.unmount();
  });

  it('clears a pending resume when native playback errors before metadata', async () => {
    const el = document.createElement('video');
    installMedia(el, {
      currentTime: 0,
      readyState: 0,
      seeking: false,
      duration: 120,
      buffered: [],
      canPlayNative: true,
    });
    const video = { current: el };
    const { source, resolve } = deferredGrant();
    const hold: { current: ResumeHold } = { current: { cancelled: false, pending: false } };
    const view = renderHook(() => usePlayerEngine(video, source, 30_000, 'a', hold));
    await act(async () => {
      resolve();
    });
    expect(hold.current.pending).toBe(true);
    await act(async () => {
      el.dispatchEvent(new Event('error'));
    });
    expect(view.result.current.error).toBe('media');
    expect(hold.current.pending).toBe(false);
    view.unmount();
  });

  it('reports a media error that arrives after metadata', async () => {
    const el = document.createElement('video');
    installMedia(el, {
      currentTime: 0,
      readyState: 1,
      seeking: false,
      duration: 120,
      buffered: [],
      canPlayNative: true,
    });
    const video = { current: el };
    const { source, resolve } = deferredGrant();
    const view = renderHook(() => usePlayerEngine(video, source, 30_000, 'a'));
    await act(async () => {
      resolve();
    });
    await act(async () => {
      el.dispatchEvent(new Event('loadedmetadata'));
    });
    expect(view.result.current.error).toBeNull();
    await act(async () => {
      el.dispatchEvent(new Event('error'));
    });
    expect(view.result.current.phase).toBe('error');
    expect(view.result.current.error).toBe('media');
    view.unmount();
  });

  it('does not apply the start time when the viewer seeked before metadata', async () => {
    const el = document.createElement('video');
    const media = installMedia(el, {
      currentTime: 0,
      readyState: 0,
      seeking: false,
      duration: 120,
      buffered: [],
      canPlayNative: true,
    });
    const video = { current: el };
    const { source, resolve } = deferredGrant();
    const hold: { current: ResumeHold } = { current: { cancelled: false, pending: false } };
    const view = renderHook(() => usePlayerEngine(video, source, 30_000, 'a', hold));
    await act(async () => {
      resolve();
    });
    hold.current.cancelled = true;
    media.currentTime = 8;
    el.dispatchEvent(new Event('loadedmetadata'));
    expect(media.currentTime).toBe(8);
    view.unmount();
  });
});
