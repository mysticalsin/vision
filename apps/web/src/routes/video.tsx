import { Film, Share2, TriangleAlert } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useParams, useSearchParams } from 'react-router';
import { MetaList } from '@/components/library/MetaList';
import { ReelButton } from '@/components/library/ReelButton';
import { SectionCapsule } from '@/components/library/SectionCapsule';
import { segmentIndexAt, TranscriptPanel } from '@/components/library/TranscriptPanel';
import { chapterAt } from '@/components/player/Chapters';
import {
  VisionPlayer,
  type GrantSource,
  type PlayerHandle,
} from '@/components/player/VisionPlayer';
import { canOpenScreenings } from '@/components/shell/nav';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/empty-state';
import { Skeleton } from '@/components/ui/skeleton';
import { api, ApiError } from '@/lib/api';
import { useMe } from '@/lib/auth';
import { cn } from '@/lib/cn';
import { formatDuration } from '@/lib/format';
import { languageName } from '@/lib/language';
import { useVideo, type VideoDetail } from '@/lib/library';

/** `?t=134000`: a start position in milliseconds. Anything else is ignored. */
export function parseStartMs(value: string | null): number | undefined {
  if (value === null || !/^\d{1,9}$/.test(value)) return undefined;
  return Number(value);
}

function VideoSkeleton() {
  return (
    <div role="status" className="grid gap-8 lg:grid-cols-[minmax(0,1fr)_24rem]">
      <span className="sr-only">Loading video</span>
      <div className="grid content-start gap-5">
        <Skeleton className="aspect-video w-full rounded-2xl" />
        <Skeleton className="h-10 w-2/3" />
        <Skeleton className="h-5 w-1/3" />
        <Skeleton className="h-24 w-full" />
      </div>
      <Skeleton className="h-96 rounded-3xl" />
    </div>
  );
}

function VideoView({ video, startMs }: { video: VideoDetail; startMs: number | undefined }) {
  const me = useMe();
  const player = useRef<PlayerHandle>(null);
  const stage = useRef<HTMLDivElement>(null);
  const [positionMs, setPositionMs] = useState(startMs ?? 0);

  const source = useMemo<GrantSource>(
    () => ({
      getGrant: (options) =>
        api(`/api/videos/${encodeURIComponent(video.id)}/playback-grant`, {
          method: 'POST',
          body: options?.native ? { native: true } : {},
        }),
    }),
    [video.id],
  );

  const seek = useCallback((ms: number) => {
    player.current?.seek(ms, { play: true });
    // On a phone the player may be scrolled out of sight by now: bring it back, never further than needed.
    stage.current?.scrollIntoView({
      block: 'nearest',
      behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth',
    });
  }, []);

  // A new `?t=` on the page already open (another jump from search) moves the playhead; the first one is the start.
  const [params] = useSearchParams();
  const wanted = parseStartMs(params.get('t'));
  const handled = useRef(wanted);
  useEffect(() => {
    if (wanted === handled.current) return;
    handled.current = wanted;
    if (wanted !== undefined) seek(wanted);
  }, [wanted, seek]);

  const activeSegment = segmentIndexAt(video.transcript, positionMs);
  const chapter = chapterAt(video.chapters, positionMs);

  return (
    <div className="grid items-start gap-8 lg:grid-cols-[minmax(0,1fr)_24rem] xl:grid-cols-[minmax(0,1fr)_28rem]">
      <div className="grid min-w-0 gap-8">
        <div ref={stage} className="grid gap-6">
          <VisionPlayer
            ref={player}
            source={source}
            chapters={video.chapters}
            title={video.title}
            onTime={setPositionMs}
            {...(video.posterUrl ? { poster: video.posterUrl } : {})}
            {...(startMs !== undefined ? { startAtMs: startMs } : {})}
            {...(me.data ? { watermarkText: me.data.email } : {})}
          />
          <header className="grid gap-4">
            <div className="flex flex-wrap items-center gap-2">
              <SectionCapsule section={video.section} />
              {video.serviceLine ? <Badge>{video.serviceLine.name}</Badge> : null}
              {video.language ? <Badge>{languageName(video.language)}</Badge> : null}
            </div>
            <h1 className="text-3xl leading-tight break-words sm:text-4xl">{video.title}</h1>
            {video.customers.length > 0 ? (
              <p className="text-base text-muted-foreground">
                {video.customers.map((c) => c.name).join(', ')}
              </p>
            ) : null}
            <div className="flex flex-wrap gap-3">
              {canOpenScreenings(me.data?.sections) ? (
                <Button asChild>
                  <Link to={`/screenings/new?videos=${encodeURIComponent(video.id)}`}>
                    <Share2 aria-hidden="true" />
                    Share
                  </Link>
                </Button>
              ) : null}
              <ReelButton videoId={video.id} title={video.title} />
            </div>
          </header>
        </div>

        {video.summary || video.description ? (
          <section aria-labelledby="summary-title" className="grid max-w-3xl gap-3">
            <h2 id="summary-title" className="text-xl">
              Summary
            </h2>
            {video.summary ? (
              <p className="text-base leading-relaxed text-foreground">{video.summary}</p>
            ) : null}
            {video.description ? (
              <p className="text-base leading-relaxed text-muted-foreground">{video.description}</p>
            ) : null}
          </section>
        ) : null}

        {video.chapters.length > 0 ? (
          <section aria-labelledby="chapters-title" className="grid gap-3">
            <h2 id="chapters-title" className="text-xl">
              Chapters
            </h2>
            <ol className="grid gap-2 sm:grid-cols-2">
              {video.chapters.map((c) => {
                const active = c === chapter;
                return (
                  <li key={c.startMs}>
                    <button
                      type="button"
                      onClick={() => seek(c.startMs)}
                      aria-current={active ? 'true' : undefined}
                      className={cn(
                        'flex w-full items-baseline gap-4 rounded-2xl border border-border bg-card px-4 py-3 text-left transition-[border-color,background-color] duration-150 hover:border-primary hover:bg-accent motion-reduce:transition-none',
                        active && 'border-primary bg-accent',
                      )}
                    >
                      <span className="w-12 shrink-0 text-sm font-medium text-link tabular-nums">
                        {formatDuration(c.startMs / 1000)}
                      </span>
                      <span className="min-w-0 text-base font-medium text-heading">{c.title}</span>
                    </button>
                  </li>
                );
              })}
            </ol>
          </section>
        ) : null}

        <section aria-labelledby="details-title" className="grid gap-4">
          <h2 id="details-title" className="text-xl">
            Details
          </h2>
          <MetaList video={video} />
        </section>
      </div>

      <TranscriptPanel
        segments={video.transcript}
        activeIndex={activeSegment}
        onSeek={seek}
        className="lg:sticky lg:top-24 lg:max-h-[calc(100dvh-8rem)]"
      />
    </div>
  );
}

/** A staff member's view of a published video: player, summary, chapters, transcript and details. */
export default function VideoPage() {
  const { id = '' } = useParams();
  const [params] = useSearchParams();
  const video = useVideo(id);

  if (video.isPending) return <VideoSkeleton />;
  if (video.isError || !video.data) {
    const missing = video.error instanceof ApiError && video.error.status === 404;
    return (
      <EmptyState
        icon={missing ? Film : TriangleAlert}
        title={missing ? 'Video not found' : 'The video could not be loaded'}
        description={
          missing
            ? 'It may have been unpublished, or the link is wrong. Browse the library to find it.'
            : 'Check your connection, then try again.'
        }
        action={
          missing ? (
            <Button asChild>
              <Link to="/">Go to the library</Link>
            </Button>
          ) : (
            <Button onClick={() => void video.refetch()}>Try again</Button>
          )
        }
      />
    );
  }
  // Keyed by video so opening another one starts a fresh player at its own `t`.
  return (
    <VideoView key={video.data.id} video={video.data} startMs={parseStartMs(params.get('t'))} />
  );
}
