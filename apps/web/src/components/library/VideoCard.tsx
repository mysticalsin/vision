import { Check, Plus } from 'lucide-react';
import { Link } from 'react-router';
import { Skeleton } from '@/components/ui/skeleton';
import { cn } from '@/lib/cn';
import { customerLine, videoPath, type VideoCard as VideoCardData } from '@/lib/library';
import { Poster } from './Poster';
import { useReelToggle } from './ReelButton';
import { SectionCapsule } from './SectionCapsule';

/**
 * A library tile. The whole card is one link to the video; "Add to reel" is a sibling button laid over the
 * poster (a button inside a link is invalid), shown on hover and on keyboard focus, and always on touch screens.
 */
export function VideoCard({ video, className }: { video: VideoCardData; className?: string }) {
  const { inReel, toggle } = useReelToggle(video.id, video.title);
  const customers = customerLine(video);
  return (
    <article
      className={cn(
        'group/card relative flex flex-col overflow-hidden rounded-2xl border border-border bg-card shadow-card transition-[transform,box-shadow] duration-200 ease-out hover:-translate-y-0.5 hover:shadow-pop motion-reduce:transition-none motion-reduce:hover:translate-y-0',
        className,
      )}
    >
      <Link
        to={videoPath(video.id)}
        className="flex flex-1 flex-col rounded-2xl text-foreground no-underline focus-visible:outline-offset-[-3px]"
      >
        <Poster src={video.posterUrl} title={video.title} durationMs={video.durationMs} />
        <div className="flex flex-1 flex-col gap-2 p-4">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <SectionCapsule section={video.section} />
            {video.serviceLine ? (
              <span className="text-xs font-medium text-muted-foreground">
                {video.serviceLine.name}
              </span>
            ) : null}
          </div>
          <h3 className="line-clamp-2 min-h-[2.75rem] text-base leading-snug font-medium text-heading">
            {video.title}
          </h3>
          {customers ? <p className="truncate text-sm text-muted-foreground">{customers}</p> : null}
        </div>
      </Link>
      <button
        type="button"
        onClick={toggle}
        aria-label={`${inReel ? 'Remove from reel' : 'Add to reel'}: ${video.title}`}
        className={cn(
          'absolute right-3 top-3 inline-flex h-9 items-center gap-1.5 rounded-full bg-white/95 px-3.5 text-sm font-medium text-ink shadow-md transition-opacity duration-150 hover:bg-white focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-purple motion-reduce:transition-none',
          // Hover-capable devices reveal it on hover or focus; touch screens have no hover, so it stays visible.
          '[@media(hover:hover)]:opacity-0 [@media(hover:hover)]:group-focus-within/card:opacity-100 [@media(hover:hover)]:group-hover/card:opacity-100 [@media(hover:hover)]:focus-visible:opacity-100',
          inReel && 'bg-purple text-white hover:bg-purple-bright [@media(hover:hover)]:opacity-100',
        )}
      >
        {inReel ? (
          <Check className="size-4" aria-hidden="true" />
        ) : (
          <Plus className="size-4" aria-hidden="true" />
        )}
        <span aria-hidden="true">{inReel ? 'Remove from reel' : 'Add to reel'}</span>
      </button>
    </article>
  );
}

export function VideoCardSkeleton({ className }: { className?: string }) {
  return (
    <div
      aria-hidden="true"
      className={cn(
        'overflow-hidden rounded-2xl border border-border bg-card shadow-card',
        className,
      )}
    >
      <Skeleton className="aspect-video w-full rounded-none" />
      <div className="grid gap-3 p-4">
        <Skeleton className="h-5 w-24 rounded-full" />
        <Skeleton className="h-5 w-full" />
        <Skeleton className="h-4 w-2/3" />
      </div>
    </div>
  );
}
