import { Loader2, Play, TriangleAlert } from 'lucide-react';
import {
  useCallback,
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
  type FocusEvent,
  type KeyboardEvent,
  type PointerEvent,
  type ReactNode,
  type Ref,
} from 'react';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/cn';
import type { Chapter } from './Chapters';
import { Controls } from './Controls';
import { PlaybackTracker, type PlayerEvent } from './events';
import type { GrantSource } from './grant-loader';
import { Watermark } from './Watermark';
import { usePlayerEngine, type PlayerErrorKind, type ResumeHold } from './use-player-engine';
import { usePlayheadWatchdog } from './use-playhead-watchdog';
import { useVideoState } from './use-video-state';

export type { Chapter } from './Chapters';
export type { PlayerEvent } from './events';
export type { Grant, GrantSource } from './grant-loader';

/** What a page can do to the player from outside, through `ref`. */
export interface PlayerHandle {
  /** Moves the playhead, clamped to the video; with `play`, starts playback from there. */
  seek: (ms: number, options?: { play?: boolean }) => void;
}

export interface VisionPlayerProps {
  ref?: Ref<PlayerHandle>;
  /** Where playback grants come from. Called again before each one expires. */
  source: GrantSource;
  /** Names the video `source` serves. When it changes the player swaps to the new video in place: same element, same fullscreen. */
  sourceKey?: string;
  /** Start playing as soon as a newly loaded video is ready (read when loading finishes). The browser may still refuse. */
  autoPlay?: boolean;
  /** Drawn over the picture inside the player's own container, so it stays on screen in fullscreen. */
  overlay?: ReactNode;
  chapters?: readonly Chapter[];
  /** Shown faintly over the picture, moving; the viewer's email in a screening. */
  watermarkText?: string;
  poster?: string;
  /** Where playback starts, in milliseconds (a shared timestamp). Read once: use the handle's `seek` afterwards. */
  startAtMs?: number;
  /** Called with the playhead in milliseconds, about four times a second while it moves. */
  onTime?: (ms: number) => void;
  /** Names the player for screen readers. */
  title?: string;
  className?: string;
  /** `sourceKey` is the video the event belongs to, even when the report is made while the video is being swapped out. */
  onEvent?: (event: PlayerEvent, sourceKey: string) => void;
}

/** Fired on the player's container for every analytics event, with the event as `detail`. */
export const PLAYER_DOM_EVENT = 'vision:player';
const HIDE_AFTER_MS = 2_500;
const clamp = (n: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, n));

const ERRORS: Record<PlayerErrorKind, { title: string; text: string; retry: string | null }> = {
  network: {
    title: 'Playback was interrupted',
    text: 'Check your connection, then try again.',
    retry: 'Try again',
  },
  grant: {
    title: 'Your viewing session ended',
    text: 'Reload the video to keep watching.',
    retry: 'Reload video',
  },
  unavailable: {
    title: 'This video is not available',
    text: 'It may have been unpublished or the link may have ended. Try again in a moment.',
    retry: 'Try again',
  },
  blocked: {
    title: 'Playback is no longer available',
    text: 'This video can no longer be played on this screening.',
    retry: 'Try again',
  },
  media: {
    title: 'This video could not be played',
    text: 'Try again. If it keeps happening, tell the Vision team.',
    retry: 'Try again',
  },
  unsupported: {
    title: 'This browser cannot play the video',
    text: 'Open Vision in a current version of Safari, Chrome, Edge or Firefox.',
    retry: null,
  },
};

type FullscreenDocument = Document & {
  webkitFullscreenElement?: Element | null;
  webkitExitFullscreen?: () => void;
};
type FullscreenElement = HTMLElement & { webkitRequestFullscreen?: () => void };

/**
 * Vision's video player: HLS through short-lived grants (renewed without interruption), custom controls, no
 * download or picture-in-picture, an optional moving watermark and analytics events. The container is what goes
 * fullscreen, so the watermark and controls stay on screen.
 */
export function VisionPlayer({
  ref,
  source,
  sourceKey = '',
  autoPlay = false,
  overlay,
  chapters = [],
  watermarkText,
  poster,
  startAtMs,
  onTime,
  title,
  className,
  onEvent,
}: VisionPlayerProps) {
  const container = useRef<HTMLDivElement>(null);
  const video = useRef<HTMLVideoElement>(null);
  const resumeHold = useRef<ResumeHold>({ cancelled: false, pending: false });
  const engine = usePlayerEngine(video, source, startAtMs, sourceKey, resumeHold);
  const state = useVideoState(video);
  usePlayheadWatchdog(video, resumeHold);

  const onTimeRef = useRef(onTime);
  onTimeRef.current = onTime;
  // A deep link must not flash 0 before the playhead arrives. After that, 0 is a real position again.
  const reportedTime = useRef((startAtMs ?? 0) <= 0);
  useEffect(() => {
    if (!reportedTime.current && state.time === 0 && (startAtMs ?? 0) > 0) return;
    reportedTime.current = true;
    onTimeRef.current?.(state.time * 1000);
  }, [state.time, startAtMs]);

  // --- Analytics -------------------------------------------------------------------------------------------------
  const onEventRef = useRef(onEvent);
  onEventRef.current = onEvent;
  useEffect(() => {
    const el = video.current;
    if (!el) return;
    el.setAttribute('disablepictureinpicture', '');
    el.setAttribute('disableremoteplayback', '');
    // One tracker per video: swapping videos flushes the old one under the old key and starts a fresh count.
    const tracker = new PlaybackTracker(
      (e) => {
        onEventRef.current?.(e, sourceKey);
        // Also a DOM event, so a page can listen without wiring a prop (and tests can observe the stream).
        container.current?.dispatchEvent(
          new CustomEvent(PLAYER_DOM_EVENT, { detail: e, bubbles: true }),
        );
      },
      () => el.currentTime * 1000,
      (event, data) => console.warn(event, data),
    );
    const stop = () => tracker.stopped();
    const onPlaying = () => tracker.playing();
    const onEnded = () => tracker.ended(el.currentTime * 1000);
    const onVisibility = () => {
      if (document.visibilityState === 'hidden') tracker.flush();
    };
    const stoppers = ['pause', 'waiting', 'error', 'emptied'];
    el.addEventListener('playing', onPlaying);
    for (const name of stoppers) el.addEventListener(name, stop);
    el.addEventListener('ended', onEnded);
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      el.removeEventListener('playing', onPlaying);
      for (const name of stoppers) el.removeEventListener(name, stop);
      el.removeEventListener('ended', onEnded);
      document.removeEventListener('visibilitychange', onVisibility);
      tracker.destroy();
    };
  }, [sourceKey]);

  // Autoplay once per loaded video: only when the engine turns ready, never on a stale "ready" of the last video.
  const autoPlayRef = useRef(autoPlay);
  autoPlayRef.current = autoPlay;
  useEffect(() => {
    if (engine.phase === 'ready' && autoPlayRef.current)
      video.current?.play().catch(() => undefined);
  }, [engine.phase]);

  // --- Controls visibility ---------------------------------------------------------------------------------------
  const [recent, setRecent] = useState(true);
  const [keyboardFocus, setKeyboardFocus] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const hideTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastPointer = useRef<string>('mouse');
  const poke = useCallback(() => {
    setRecent(true);
    if (hideTimer.current) clearTimeout(hideTimer.current);
    hideTimer.current = setTimeout(() => setRecent(false), HIDE_AFTER_MS);
  }, []);
  useEffect(() => {
    poke();
    return () => {
      if (hideTimer.current) clearTimeout(hideTimer.current);
    };
  }, [poke]);

  const idle = !state.paused && !state.ended;
  const showControls = !idle || recent || keyboardFocus || menuOpen || engine.phase !== 'ready';

  // --- Fullscreen: the container, not the video ------------------------------------------------------------------
  const [nativeFullscreen, setNativeFullscreen] = useState(false);
  const [pseudoFullscreen, setPseudoFullscreen] = useState(false);
  const fullscreen = nativeFullscreen || pseudoFullscreen;
  useEffect(() => {
    const update = () => {
      const doc = document as FullscreenDocument;
      setNativeFullscreen(
        (doc.fullscreenElement ?? doc.webkitFullscreenElement) === container.current,
      );
    };
    document.addEventListener('fullscreenchange', update);
    document.addEventListener('webkitfullscreenchange', update);
    return () => {
      document.removeEventListener('fullscreenchange', update);
      document.removeEventListener('webkitfullscreenchange', update);
    };
  }, []);
  const toggleFullscreen = () => {
    const el = container.current as FullscreenElement | null;
    if (!el) return;
    const doc = document as FullscreenDocument;
    if (pseudoFullscreen) return setPseudoFullscreen(false);
    if (nativeFullscreen) {
      void (doc.exitFullscreen?.() ?? doc.webkitExitFullscreen?.());
    } else if (el.requestFullscreen) {
      el.requestFullscreen().catch(() => setPseudoFullscreen(true));
    } else if (el.webkitRequestFullscreen) {
      el.webkitRequestFullscreen();
    } else {
      // iPhone Safari cannot fullscreen an element; filling the window keeps the watermark and controls.
      setPseudoFullscreen(true);
    }
  };

  // --- Actions ---------------------------------------------------------------------------------------------------
  const togglePlay = () => {
    const el = video.current;
    if (!el) return;
    if (el.paused || el.ended) el.play().catch(() => undefined);
    else el.pause();
  };
  const seekTo = (seconds: number) => {
    const el = video.current;
    // A chapter, transcript or keyboard seek wins over a start time that has not landed yet.
    resumeHold.current.cancelled = true;
    const next = clamp(seconds, 0, el && Number.isFinite(el.duration) ? el.duration : seconds);
    if (el) el.currentTime = next;
    // The element may already be at this time, so no timeupdate follows. The page still needs it:
    // a deep link must not keep a later chapter selected after the viewer returns to the start.
    reportedTime.current = true;
    onTimeRef.current?.(next * 1000);
  };
  useImperativeHandle(ref, () => ({
    seek: (ms, options) => {
      const el = video.current;
      if (!el) return;
      seekTo(ms / 1000);
      if (options?.play && el.paused) el.play().catch(() => undefined);
    },
  }));
  const setVolume = (v: number) => {
    const el = video.current;
    if (!el) return;
    el.volume = clamp(v, 0, 1);
    el.muted = v <= 0;
  };
  const toggleMute = () => {
    const el = video.current;
    if (!el) return;
    if (el.muted || el.volume === 0) {
      el.muted = false;
      if (el.volume === 0) el.volume = 0.5;
    } else el.muted = true;
  };

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    poke();
    if (e.defaultPrevented || e.altKey || e.ctrlKey || e.metaKey) return;
    const el = video.current;
    if (!el) return;
    const own = e.target === e.currentTarget || e.target === el;
    const handled = (fn: () => void) => {
      e.preventDefault();
      fn();
    };
    switch (e.key) {
      case ' ':
        if (own) handled(togglePlay);
        return;
      case 'k':
      case 'K':
        return handled(togglePlay);
      case 'ArrowLeft':
        return handled(() => seekTo(el.currentTime - 5));
      case 'ArrowRight':
        return handled(() => seekTo(el.currentTime + 5));
      case 'j':
      case 'J':
        return handled(() => seekTo(el.currentTime - 10));
      case 'l':
      case 'L':
        return handled(() => seekTo(el.currentTime + 10));
      case 'ArrowUp':
        return handled(() => setVolume((el.muted ? 0 : el.volume) + 0.05));
      case 'ArrowDown':
        return handled(() => setVolume((el.muted ? 0 : el.volume) - 0.05));
      case 'm':
      case 'M':
        return handled(toggleMute);
      case 'f':
      case 'F':
        return handled(toggleFullscreen);
      case 'Escape':
        if (pseudoFullscreen) handled(() => setPseudoFullscreen(false));
    }
  };

  const onFocus = (e: FocusEvent<HTMLDivElement>) => {
    setKeyboardFocus(e.target !== e.currentTarget && e.target.matches(':focus-visible'));
  };
  const onBlur = (e: FocusEvent<HTMLDivElement>) => {
    if (!e.currentTarget.contains(e.relatedTarget)) setKeyboardFocus(false);
  };
  const onPointer = (e: PointerEvent<HTMLDivElement>) => {
    lastPointer.current = e.pointerType;
    poke();
  };

  const error = engine.phase === 'error' && engine.error ? ERRORS[engine.error] : null;
  const waiting = !error && (engine.phase === 'loading' || state.buffering);

  return (
    <div
      ref={container}
      role="group"
      aria-roledescription="video player"
      aria-label={title ? `${title}, video player` : 'Video player'}
      tabIndex={0}
      data-controls={showControls ? 'visible' : 'hidden'}
      data-fullscreen={fullscreen}
      onKeyDown={onKeyDown}
      onPointerMove={onPointer}
      onPointerDown={onPointer}
      onFocus={onFocus}
      onBlur={onBlur}
      onContextMenu={(e) => e.preventDefault()}
      className={cn(
        'relative isolate aspect-video w-full overflow-hidden rounded-2xl bg-[#0c090e] text-white outline-none select-none [&_:focus-visible]:outline-2 [&_:focus-visible]:outline-offset-2 [&_:focus-visible]:outline-yellow focus-visible:ring-2 focus-visible:ring-yellow',
        'data-[fullscreen=true]:aspect-auto data-[fullscreen=true]:rounded-none [&:fullscreen]:aspect-auto [&:fullscreen]:rounded-none',
        pseudoFullscreen && 'fixed inset-0 z-[100] h-dvh w-dvw',
        idle && !showControls && 'cursor-none',
        className,
      )}
    >
      <video
        ref={video}
        poster={poster}
        playsInline
        preload="metadata"
        controlsList="nodownload noremoteplayback"
        disablePictureInPicture
        disableRemotePlayback
        x-webkit-airplay="deny"
        aria-label={title}
        onContextMenu={(e) => e.preventDefault()}
        onClick={() => {
          if (lastPointer.current === 'touch' && !showControls) return poke();
          togglePlay();
        }}
        onDoubleClick={toggleFullscreen}
        className="size-full object-contain"
      />

      {watermarkText ? <Watermark text={watermarkText} /> : null}
      {overlay}

      {state.paused && !state.ended && engine.phase === 'ready' && !error ? (
        <div
          aria-hidden="true"
          onClick={togglePlay}
          className="absolute left-1/2 top-1/2 z-[15] grid size-20 -translate-x-1/2 -translate-y-1/2 place-items-center cursor-pointer rounded-full bg-purple/90 text-white shadow-pop backdrop-blur transition-transform duration-200 ease-out hover:scale-105 motion-reduce:transition-none max-sm:hidden"
        >
          <Play className="ml-1 size-9" fill="currentColor" aria-hidden="true" />
        </div>
      ) : null}

      {waiting ? (
        <div
          role="status"
          className="pointer-events-none absolute inset-0 z-[15] grid place-items-center"
        >
          <Loader2
            className="size-10 animate-spin text-white/90 motion-reduce:animate-none"
            aria-hidden="true"
          />
          <span className="sr-only">
            {engine.phase === 'loading' ? 'Loading video' : 'Buffering'}
          </span>
        </div>
      ) : null}

      {error ? (
        <div
          role="alert"
          className="absolute inset-0 z-[25] grid place-items-center bg-[#17121a] p-6 text-center"
        >
          <div className="grid max-w-sm justify-items-center gap-3">
            <span className="grid size-14 place-items-center rounded-full bg-white/10 text-yellow">
              <TriangleAlert className="size-7" aria-hidden="true" />
            </span>
            <h2 className="text-lg font-medium text-white">{error.title}</h2>
            <p className="text-sm text-white/75">{error.text}</p>
            {error.retry ? (
              <Button onClick={engine.retry} className="mt-2">
                {error.retry}
              </Button>
            ) : null}
          </div>
        </div>
      ) : null}

      <div
        className={cn(
          'transition-opacity duration-200 ease-out motion-reduce:transition-none',
          showControls ? 'opacity-100' : 'pointer-events-none opacity-0',
        )}
        {...(showControls ? {} : { inert: true })}
      >
        {engine.phase === 'ready' ? (
          <Controls
            state={state}
            chapters={chapters}
            levels={engine.levels}
            chosenLevel={engine.chosen}
            activeLevel={engine.active}
            fullscreen={fullscreen}
            onTogglePlay={togglePlay}
            onSeek={seekTo}
            onVolume={setVolume}
            onToggleMute={toggleMute}
            onRate={(r) => {
              if (video.current) video.current.playbackRate = r;
            }}
            onQuality={engine.setQuality}
            onFullscreen={toggleFullscreen}
            onMenuOpenChange={setMenuOpen}
          />
        ) : null}
      </div>
    </div>
  );
}
