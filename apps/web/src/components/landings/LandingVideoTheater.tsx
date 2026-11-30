import { playableVideoSrc, type LandingVideoAttachment } from '@vision/core';
import { Clock, Film, ListVideo, Play } from 'lucide-react';
import {
  useCallback,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
  type Ref,
} from 'react';
import { chapterAt, type Chapter } from '@/components/player/Chapters';
import { formatClock } from '@/components/player/time';
import {
  VisionPlayer,
  type Grant,
  type GrantSource,
  type PlayerHandle,
} from '@/components/player/VisionPlayer';
import { api } from '@/lib/api';

export interface LandingVideoTheaterProps {
  ref?: Ref<PlayerHandle>;
  videos: readonly LandingVideoAttachment[];
  grantEndpoint?: (videoId: string) => string;
  posterEndpoint?: (videoId: string) => string;
  watermarkText?: string | null;
  customer?: 'mantu' | 'amaris' | null;
}

function resolvePoster(
  video: LandingVideoAttachment,
  posterEndpoint?: (videoId: string) => string,
): string | undefined {
  if (video.poster) {
    const safe = playableVideoSrc(video.poster);
    if (safe) return safe;
  }
  if (video.kind === 'library' && posterEndpoint) {
    return posterEndpoint(video.id);
  }
  return undefined;
}

function formatDurationMs(durationMs: number | undefined): string | null {
  if (durationMs === undefined || !Number.isFinite(durationMs) || durationMs <= 0) return null;
  return formatClock(durationMs / 1000);
}

interface LibraryStageProps {
  video: LandingVideoAttachment;
  grantEndpoint: (videoId: string) => string;
  poster?: string;
  watermarkText?: string | null;
  chapters: readonly Chapter[];
  playerRef: Ref<PlayerHandle>;
  onTime: (ms: number) => void;
}

function LibraryPlayerStage({
  video,
  grantEndpoint,
  poster,
  watermarkText,
  chapters,
  playerRef,
  onTime,
}: LibraryStageProps) {
  const source = useMemo<GrantSource>(
    () => ({
      getGrant: (options) =>
        api<Grant>(grantEndpoint(video.id), {
          method: 'POST',
          body: { native: options?.native === true },
        }),
    }),
    [grantEndpoint, video.id],
  );

  return (
    <VisionPlayer
      ref={playerRef}
      source={source}
      sourceKey={video.id}
      chapters={chapters}
      title={video.title}
      onTime={onTime}
      className="plp-vision-player"
      {...(poster ? { poster } : {})}
      {...(watermarkText ? { watermarkText } : {})}
    />
  );
}

/**
 * Private cinema theater for personalized landings.
 * Supports Vision HLS playback via short-lived grants, native MP4/sample playback,
 * interactive chapter jump pills, AI summaries, and multi-video reel switching.
 */
export function LandingVideoTheater({
  ref,
  videos,
  grantEndpoint,
  posterEndpoint,
  watermarkText,
  customer,
}: LandingVideoTheaterProps) {
  const defaultVideo = useMemo(
    () => videos.find((video) => video.featured) ?? videos[0] ?? null,
    [videos],
  );
  const [selectedId, setSelectedId] = useState<string>(() => defaultVideo?.id ?? '');
  const [positionMs, setPositionMs] = useState(0);

  const stageRef = useRef<HTMLDivElement>(null);
  const visionPlayerRef = useRef<PlayerHandle>(null);
  const nativeVideoRef = useRef<HTMLVideoElement>(null);

  const activeVideo = useMemo(
    () => videos.find((video) => video.id === selectedId) ?? defaultVideo,
    [defaultVideo, selectedId, videos],
  );

  const activeId = activeVideo?.id ?? '';

  useEffect(() => {
    setPositionMs(0);
  }, [activeId]);

  const useVisionPlayer = Boolean(
    activeVideo && activeVideo.kind === 'library' && grantEndpoint !== undefined,
  );

  const seekTo = useCallback(
    (ms: number, play = true) => {
      const targetMs = Math.max(0, Math.round(ms));
      setPositionMs(targetMs);
      if (useVisionPlayer) {
        visionPlayerRef.current?.seek(targetMs, { play });
      } else if (nativeVideoRef.current) {
        nativeVideoRef.current.currentTime = targetMs / 1000;
        if (play) {
          const maybePromise = nativeVideoRef.current.play?.();
          if (maybePromise && typeof maybePromise.catch === 'function') {
            void maybePromise.catch(() => undefined);
          }
        }
      }
      if (stageRef.current && typeof stageRef.current.scrollIntoView === 'function') {
        const reduced =
          typeof window !== 'undefined' &&
          typeof window.matchMedia === 'function' &&
          window.matchMedia('(prefers-reduced-motion: reduce)').matches;
        stageRef.current.scrollIntoView({
          block: 'nearest',
          behavior: reduced ? 'auto' : 'smooth',
        });
      }
    },
    [useVisionPlayer],
  );

  useImperativeHandle(
    ref,
    () => ({
      seek: (ms: number, options?: { play?: boolean }) => {
        seekTo(ms, options?.play ?? false);
      },
    }),
    [seekTo],
  );

  if (!activeVideo) return null;

  const activeIndex = Math.max(
    0,
    videos.findIndex((video) => video.id === activeVideo.id),
  );
  const activePoster = resolvePoster(activeVideo, posterEndpoint);
  const playableSrc = playableVideoSrc(activeVideo.src);
  const chapters = activeVideo.chapters ?? [];
  const playerChapters: readonly Chapter[] = chapters.map((chapter) => ({
    startMs: chapter.startMs,
    title: chapter.title,
  }));
  const currentChapter = chapterAt(playerChapters, positionMs);
  const formattedDuration = formatDurationMs(activeVideo.durationMs);
  const hasSideRail = chapters.length > 0;

  return (
    <div
      className="plp-theater"
      data-region="film"
      data-has-chapters={hasSideRail ? 'true' : 'false'}
      data-multi-reel={videos.length > 1 ? 'true' : 'false'}
      data-theater-customer={customer ?? undefined}
    >
      <div className="plp-theater-grid">
        <div ref={stageRef} className="plp-theater-screen">
          <div className="plp-screen-frame">
            {useVisionPlayer && grantEndpoint ? (
              <LibraryPlayerStage
                video={activeVideo}
                grantEndpoint={grantEndpoint}
                chapters={playerChapters}
                playerRef={visionPlayerRef}
                onTime={setPositionMs}
                {...(activePoster ? { poster: activePoster } : {})}
                {...(watermarkText !== undefined ? { watermarkText } : {})}
              />
            ) : playableSrc ? (
              <video
                ref={nativeVideoRef}
                key={activeVideo.id}
                className="plp-native-video"
                controls
                playsInline
                preload="metadata"
                poster={activePoster}
                src={playableSrc}
                aria-label={activeVideo.title}
                data-video-kind={activeVideo.kind}
                data-offer="film"
                onTimeUpdate={(event) => {
                  setPositionMs(Math.round(event.currentTarget.currentTime * 1000));
                }}
              />
            ) : (
              <div className="plp-screen-fallback" data-video-kind={activeVideo.kind}>
                {activePoster ? (
                  <img
                    className="plp-screen-fallback-poster"
                    src={activePoster}
                    alt={activeVideo.title}
                  />
                ) : null}
                <div className="plp-screen-fallback-caption">
                  <Film size={20} aria-hidden="true" />
                  <span>{activeVideo.title}</span>
                </div>
              </div>
            )}
          </div>

          <div className="plp-screen-meta">
            <div className="plp-screen-meta-top">
              <div className="plp-screen-title-group">
                {videos.length > 1 ? (
                  <span className="plp-screen-counter">
                    {`Film ${String(activeIndex + 1).padStart(2, '0')} / ${String(videos.length).padStart(2, '0')}`}
                  </span>
                ) : null}
                <h2 className="plp-screen-title">{activeVideo.title}</h2>
              </div>
              <div className="plp-screen-badges">
                {activeVideo.serviceLine ? (
                  <span className="plp-meta-pill">{activeVideo.serviceLine}</span>
                ) : null}
                {formattedDuration ? (
                  <span className="plp-meta-pill plp-meta-pill-num">
                    <Clock size={13} aria-hidden="true" />
                    <span>{formattedDuration}</span>
                  </span>
                ) : null}
              </div>
            </div>

            {activeVideo.summary ? (
              <p className="plp-screen-summary">{activeVideo.summary}</p>
            ) : activeVideo.caption ? (
              <p className="plp-screen-summary">{activeVideo.caption}</p>
            ) : null}
          </div>
        </div>

        {hasSideRail ? (
          <aside className="plp-chapters" aria-label="Video chapters">
            <div className="plp-chapters-head">
              <span className="plp-chapters-label">
                <ListVideo size={15} aria-hidden="true" />
                <span>Chapters</span>
              </span>
              <span className="plp-chapters-count">
                {`${chapters.length} ${chapters.length === 1 ? 'chapter' : 'chapters'}`}
              </span>
            </div>
            <ol className="plp-chapters-list">
              {chapters.map((chapter, index) => {
                const isActive =
                  currentChapter !== undefined &&
                  currentChapter.startMs === chapter.startMs &&
                  currentChapter.title === chapter.title;
                const stamp = formatClock(chapter.startMs / 1000);
                return (
                  <li key={`${activeVideo.id}-ch-${chapter.startMs}-${index}`}>
                    <button
                      type="button"
                      className="plp-chapter-pill"
                      data-active={isActive ? 'true' : 'false'}
                      aria-current={isActive ? 'true' : undefined}
                      onClick={() => seekTo(chapter.startMs, true)}
                    >
                      <span className="plp-chapter-time">{stamp}</span>
                      <span className="plp-chapter-body">
                        <span className="plp-chapter-title">{chapter.title}</span>
                        {chapter.summary ? (
                          <span className="plp-chapter-summary">{chapter.summary}</span>
                        ) : null}
                      </span>
                    </button>
                  </li>
                );
              })}
            </ol>
          </aside>
        ) : null}
      </div>

      {videos.length > 1 ? (
        <div className="plp-reel" role="group" aria-label="Briefing videos">
          <div className="plp-reel-head">
            <span className="plp-reel-label">Screening Reel</span>
            <span className="plp-reel-count">{`${videos.length} films`}</span>
          </div>
          <div className="plp-reel-track">
            {videos.map((video, index) => {
              const isSelected = video.id === activeVideo.id;
              const thumb = resolvePoster(video, posterEndpoint);
              const dur = formatDurationMs(video.durationMs);
              const chapterCount = video.chapters?.length ?? 0;
              return (
                <button
                  key={video.id}
                  type="button"
                  className="plp-reel-card"
                  aria-pressed={isSelected}
                  data-active={isSelected ? 'true' : 'false'}
                  onClick={() => setSelectedId(video.id)}
                >
                  <span className="plp-reel-thumb" aria-hidden="true">
                    {thumb ? (
                      <img src={thumb} alt="" loading="lazy" />
                    ) : (
                      <span className="plp-reel-thumb-placeholder">
                        <Play size={16} />
                      </span>
                    )}
                    {dur ? <span className="plp-reel-duration">{dur}</span> : null}
                  </span>
                  <span className="plp-reel-copy">
                    <span className="plp-reel-index">{String(index + 1).padStart(2, '0')}</span>
                    <span className="plp-reel-title">{video.title}</span>
                    {chapterCount > 0 ? (
                      <span className="plp-reel-chapters">
                        {`${chapterCount} ${chapterCount === 1 ? 'chapter' : 'chapters'}`}
                      </span>
                    ) : null}
                  </span>
                </button>
              );
            })}
          </div>
        </div>
      ) : null}
    </div>
  );
}
