import {
  applyTransition,
  initialPlayerEngine,
  transitionPlayerEngine,
  type PlayerEngineEvent,
  type PlayerEngineState,
  type PlayerErrorKind,
  type PlayerLevel,
  type TransitionLog,
} from '@vision/core';
import Hls, { type Level } from 'hls.js';
import { useCallback, useEffect, useRef, useState, type RefObject } from 'react';
import { ApiError } from '@/lib/api';
import { GrantManager, createGrantLoader, type GrantSource } from './grant-loader';
import { forwardBufferSeconds, resumeStep, resumeTargetSeconds } from './resume-seek';

/** Shared with the playhead watchdog: a resume that has not landed yet must not be snapped away. */
export interface ResumeHold {
  /** A viewer seek happened, so the original start must not be applied. */
  cancelled: boolean;
  /** True from the start of a resume until the playhead has landed or the resume was cancelled. */
  pending: boolean;
}

export type { PlayerErrorKind };

export type QualityLevel = PlayerLevel;

export interface EngineState {
  phase: PlayerEngineState['status'];
  error: PlayerErrorKind | null;
  levels: readonly QualityLevel[];
  /** The level the viewer chose; -1 is Auto. */
  chosen: number;
  /** The level playing now. */
  active: number;
}

const playerLog: TransitionLog = (event, data) => {
  console.warn(event, data);
};

function toView(state: PlayerEngineState): EngineState {
  return {
    phase: state.status,
    error: state.status === 'error' ? state.error : null,
    levels: state.levels,
    chosen: state.chosen,
    active: state.active,
  };
}

const NATIVE_HLS = 'application/vnd.apple.mpegurl';

function classifyGrantError(err: unknown): PlayerErrorKind {
  if (err instanceof ApiError) return err.status === 0 ? 'network' : 'unavailable';
  return 'network';
}

/** Statuses that mean a new grant will not resume playback. A network failure is not one of them. */
const GRANT_REFUSED = new Set([401, 403, 404, 410]);

function grantRefused(err: unknown): boolean {
  return err instanceof ApiError && GRANT_REFUSED.has(err.status);
}

/**
 * Connects a <video> to a grant-backed HLS stream: hls.js (MSE, including Safari's ManagedMediaSource) when it
 * is supported, otherwise the browser's own HLS with a grant that lasts the whole video. Returns the quality
 * levels, the loading and error state, and `retry`, which rebuilds the pipeline from the current position
 * with a fresh grant. `startAtMs` is where the first load starts. Changing `sourceKey` swaps in the stream of the `source`
 * passed with it, in place (a fullscreen player stays fullscreen).
 */
export function usePlayerEngine(
  video: RefObject<HTMLVideoElement | null>,
  source: GrantSource,
  startAtMs = 0,
  sourceKey = '',
  /** Set `cancelled` when the viewer seeks, so a pending start time is not applied later. */
  resumeHold?: RefObject<ResumeHold>,
) {
  const [machine, setMachine] = useState<PlayerEngineState>(initialPlayerEngine);
  const [attempt, setAttempt] = useState(0);
  const hlsRef = useRef<Hls | null>(null);
  const machineRef = useRef(machine);
  machineRef.current = machine;
  const sourceRef = useRef(source);
  sourceRef.current = source;
  const resumeAt = useRef(Math.max(0, startAtMs) / 1000);
  // A different `sourceKey` is a different video: it starts from the beginning, not from where the last one was.
  const loadedKey = useRef(sourceKey);
  if (loadedKey.current !== sourceKey) {
    loadedKey.current = sourceKey;
    resumeAt.current = 0;
  }

  useEffect(() => {
    const el = video.current;
    if (!el) return;
    if (resumeHold) {
      resumeHold.current.cancelled = false;
      // Stays set through a `direct` seek. The watchdog stands down until this clears.
      resumeHold.current.pending = resumeAt.current > 0;
    }
    let cancelled = false;
    let manager: GrantManager | null = null;
    let hls: Hls | null = null;
    let removePlace = () => {};
    const apply = (event: PlayerEngineEvent) => {
      setMachine((current) => {
        const next = applyTransition(
          current,
          transitionPlayerEngine(current, event),
          playerLog,
        ).state;
        machineRef.current = next;
        return next;
      });
    };
    apply({ type: 'reset' });

    let stopped = false;
    const fail = (error: PlayerErrorKind) => {
      if (cancelled || stopped) return;
      stopped = true;
      // The resume will not land. The watchdog may nudge again.
      if (resumeHold) resumeHold.current.pending = false;
      resumeAt.current = el.currentTime || resumeAt.current;
      hls?.stopLoad();
      apply({ type: 'fail', error });
    };

    const useHls = Hls.isSupported();
    const native = !useHls && el.canPlayType(NATIVE_HLS) !== '';
    if (!useHls && !native) {
      if (resumeHold) resumeHold.current.pending = false;
      apply({ type: 'unsupported' });
      return;
    }

    // A 403 on a segment is an expired grant until the server refuses to issue another one.
    // Archive, removal, a closed room, and a domain lock all refuse that request.
    let withdrawn = false;
    const grants = new GrantManager(
      {
        getGrant: (options) =>
          sourceRef.current.getGrant(options).catch((err: unknown) => {
            if (grantRefused(err)) withdrawn = true;
            throw err;
          }),
      },
      { native },
    );
    manager = grants;

    const onVisible = () => {
      if (document.visibilityState === 'visible') grants.refreshIfDue();
    };
    document.addEventListener('visibilitychange', onVisible);

    grants.start().then(
      (grant) => {
        if (cancelled) return;
        const url = `${grant.base}master.m3u8`;
        const start = resumeAt.current;

        if (native) {
          // Native HLS: the long grant is in the address, so this one is visible to the browser's own player.
          el.src = url;
          const onMeta = () => {
            el.removeEventListener('loadedmetadata', onMeta);
            if (resumeHold) resumeHold.current.pending = false;
            // A viewer seek, or a source swap that already removed this listener, wins.
            if (!resumeHold?.current.cancelled && start > 0) el.currentTime = start;
            if (!cancelled) apply({ type: 'manifest', levels: [] });
          };
          const onError = () => {
            el.removeEventListener('loadedmetadata', onMeta);
            el.removeEventListener('error', onError);
            fail('media');
          };
          el.addEventListener('loadedmetadata', onMeta);
          el.addEventListener('error', onError);
          removePlace = () => {
            el.removeEventListener('loadedmetadata', onMeta);
            el.removeEventListener('error', onError);
          };
          return;
        }

        hls = new Hls({
          loader: createGrantLoader(grants, Hls.DefaultConfig.loader),
          // The resume position is applied by `place` below, after the segments it needs
          // have finished loading. `startPosition` seeks in the same turn as the next request.
          startPosition: -1,
          capLevelToPlayerSize: true,
        });
        const session = hls;
        hlsRef.current = session;
        let recovered = false;
        const inflight = new Set<string>();
        let placed = start <= 0;
        let directed = false;
        const ranges = () => {
          const buffered: Array<[number, number]> = [];
          for (let i = 0; i < el.buffered.length; i++)
            buffered.push([el.buffered.start(i) ?? 0, el.buffered.end(i) ?? 0]);
          return buffered;
        };
        const place = () => {
          if (cancelled || placed || start <= 0) return;
          const level = session.levels?.[session.loadLevel >= 0 ? session.loadLevel : 0];
          const duration = Number.isFinite(el.duration) ? el.duration : 0;
          const target = resumeTargetSeconds({ startSeconds: start, durationSeconds: duration });
          const action = resumeStep({
            startSeconds: start,
            durationSeconds: duration,
            readyState: el.readyState,
            seeking: el.seeking,
            inflight: inflight.size,
            buffered: ranges(),
            currentTime: el.currentTime,
            cancelled: resumeHold?.current.cancelled ?? false,
            directed,
            // A start inside this horizon is fetched from 0. Only a start past it needs
            // the idle playhead move; doing that earlier seeks onto a segment still in flight.
            // hls.js sizes the horizon from maxBitrate (the peak), not the playlist bandwidth.
            forwardSeconds: forwardBufferSeconds(level?.maxBitrate ?? level?.bitrate ?? 0, {
              maxBufferLength: session.config.maxBufferLength,
              maxMaxBufferLength: session.config.maxMaxBufferLength,
              maxBufferSize: session.config.maxBufferSize,
            }),
          });
          if (action === 'done') {
            placed = true;
            // Landed, or the viewer cancelled. The watchdog may nudge again.
            if (resumeHold) resumeHold.current.pending = false;
            return;
          }
          if (action === 'wait') return;
          // `direct` and `seek` both assign currentTime while nothing is in flight.
          // Inside the buffered range that lands the playhead. Past the forward buffer
          // it is what makes hls.js request the later segment. `pending` stays set
          // across that far seek so the watchdog cannot snap it back to the start gap.
          // A viewer seek sets `resumeHold.cancelled` first, so this assignment is not
          // repeated over theirs.
          if (action === 'direct') directed = true;
          else {
            placed = true;
            if (resumeHold) resumeHold.current.pending = false;
          }
          el.currentTime = target;
        };
        const fragKey = (frag: { sn: number | 'initSegment'; type?: string; level?: number }) =>
          `${frag.type ?? 'main'}:${frag.level ?? 0}:${frag.sn}`;
        hls.on(Hls.Events.FRAG_LOADING, (_e, data) => {
          inflight.add(fragKey(data.frag));
        });
        hls.on(Hls.Events.FRAG_LOADED, (_e, data) => {
          inflight.delete(fragKey(data.frag));
          place();
        });
        hls.on(Hls.Events.FRAG_BUFFERED, () => place());
        hls.on(Hls.Events.FRAG_LOAD_EMERGENCY_ABORTED, (_e, data) => {
          inflight.delete(fragKey(data.frag));
          place();
        });
        el.addEventListener('loadedmetadata', place);
        el.addEventListener('progress', place);
        el.addEventListener('seeked', place);
        removePlace = () => {
          el.removeEventListener('loadedmetadata', place);
          el.removeEventListener('progress', place);
          el.removeEventListener('seeked', place);
        };
        hls.on(Hls.Events.MANIFEST_PARSED, (_e, data) => {
          if (cancelled) return;
          const levels = data.levels.map((l: Level, index: number) => ({
            index,
            height: l.height,
            bitrate: l.bitrate,
          }));
          apply({ type: 'manifest', levels });
        });
        hls.on(Hls.Events.LEVEL_SWITCHED, (_e, data) => {
          if (!cancelled) apply({ type: 'level', active: data.level });
        });
        hls.on(Hls.Events.ERROR, (_e, data) => {
          if (data.frag) inflight.delete(fragKey(data.frag));
          // The grant refresh already failed, so this 403 will not start playing again.
          // Stop here: hls.js would otherwise keep asking for the same segment.
          if (
            withdrawn &&
            data.type === Hls.ErrorTypes.NETWORK_ERROR &&
            data.response?.code === 403
          ) {
            fail('unavailable');
            return;
          }
          // The failed request is no longer in flight, so a resume waiting on it can proceed.
          if (!data.fatal) {
            place();
            return;
          }
          if (data.type === Hls.ErrorTypes.MEDIA_ERROR && !recovered) {
            recovered = true;
            hls?.recoverMediaError();
            return;
          }
          if (data.type === Hls.ErrorTypes.NETWORK_ERROR) {
            fail(data.response?.code === 403 ? 'grant' : 'network');
          } else {
            fail('media');
          }
        });
        hls.attachMedia(el);
        hls.loadSource(url);
      },
      (err: unknown) => fail(classifyGrantError(err)),
    );

    return () => {
      cancelled = true;
      removePlace();
      document.removeEventListener('visibilitychange', onVisible);
      manager?.destroy();
      hls?.destroy();
      hlsRef.current = null;
      el.removeAttribute('src');
      el.load();
    };
  }, [video, attempt, sourceKey]);

  const retry = useCallback(() => setAttempt((n) => n + 1), []);

  const setQuality = useCallback((index: number) => {
    const hls = hlsRef.current;
    if (!hls) return;
    const current = machineRef.current;
    const result = transitionPlayerEngine(current, { type: 'choose', chosen: index });
    const applied = applyTransition(current, result, playerLog);
    if (!result.ok) return;
    hls.nextLevel = index;
    machineRef.current = applied.state;
    setMachine(applied.state);
  }, []);

  return { ...toView(machine), retry, setQuality };
}
