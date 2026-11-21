import { Play, Share2 } from 'lucide-react';
import { Link } from 'react-router';
import { canOpenScreenings } from '@/components/shell/nav';
import { Capsule } from '@/components/ui/capsule';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { useMe } from '@/lib/auth';
import { formatDate, formatDuration } from '@/lib/format';
import { videoPath, useVideo, type VideoCard } from '@/lib/library';
import { Poster } from './Poster';
import { SECTION_LABEL } from './SectionCapsule';

const EXCERPT = 220;

const excerpt = (text: string) => {
  const flat = text.replace(/\s+/g, ' ').trim();
  if (flat.length <= EXCERPT) return flat;
  const cut = flat.slice(0, EXCERPT);
  return `${cut.slice(0, Math.max(cut.lastIndexOf(' '), 80)).trimEnd()}…`;
};

/** The featured video (the latest published): dark Mantu gradient, poster, summary excerpt and the two main actions. */
export function Hero({ video }: { video: VideoCard }) {
  const me = useMe();
  const detail = useVideo(video.id);
  const summary = detail.data?.summary;
  const customers = video.customers.map((c) => c.name).join(', ');
  const facts = [
    video.section ? SECTION_LABEL[video.section] : null,
    video.serviceLine?.name ?? null,
    video.durationMs ? formatDuration(video.durationMs / 1000) : null,
    video.publishedAt ? formatDate(video.publishedAt) : null,
  ].filter((f): f is string => f !== null);

  return (
    // `dark` scopes the dark tokens to the hero, whatever the staff theme.
    <section
      aria-labelledby="hero-title"
      className="dark relative isolate overflow-hidden rounded-3xl bg-(image:--gradient-hero) text-foreground shadow-pop"
    >
      <img
        src="/brand/wave.png"
        alt=""
        aria-hidden="true"
        className="pointer-events-none absolute -right-1/4 top-1/2 -z-10 w-[150%] max-w-none -translate-y-1/2 opacity-[0.14] mix-blend-screen lg:-right-10 lg:w-[80%]"
      />
      <Capsule size="xl" tone="dark" className="-left-44 -top-28 -z-10 -rotate-[30deg]" />
      <div className="grid items-center gap-8 p-6 sm:p-10 lg:grid-cols-[minmax(0,5fr)_minmax(0,6fr)] lg:gap-12 lg:p-14">
        <div className="order-2 grid gap-5 lg:order-1">
          <p className="inline-flex w-fit items-center rounded-full bg-yellow px-3 py-1 text-xs font-medium tracking-wide text-ink uppercase">
            Featured
          </p>
          <h2
            id="hero-title"
            className="text-3xl leading-[1.1] font-bold text-white sm:text-4xl xl:text-5xl"
          >
            {video.title}
          </h2>
          {customers ? <p className="text-base font-medium text-white/85">{customers}</p> : null}
          {summary ? (
            <p className="max-w-xl text-base leading-relaxed text-white/80">{excerpt(summary)}</p>
          ) : detail.isPending ? (
            <div aria-hidden="true" className="grid max-w-xl gap-2">
              <Skeleton className="h-4 w-full bg-white/10" />
              <Skeleton className="h-4 w-4/5 bg-white/10" />
            </div>
          ) : null}
          {facts.length > 0 ? (
            <p className="text-sm text-white/70 tabular-nums">{facts.join('  ·  ')}</p>
          ) : null}
          <div className="mt-2 flex flex-wrap gap-3">
            <Button asChild size="lg">
              <Link to={videoPath(video.id)}>
                <Play fill="currentColor" aria-hidden="true" />
                Watch<span className="sr-only">: {video.title}</span>
              </Link>
            </Button>
            {canOpenScreenings(me.data?.sections) ? (
              <Button asChild size="lg" variant="secondary">
                <Link to={`/screenings/new?videos=${encodeURIComponent(video.id)}`}>
                  <Share2 aria-hidden="true" />
                  Share<span className="sr-only">: {video.title}</span>
                </Link>
              </Button>
            ) : null}
          </div>
        </div>
        <Link
          to={videoPath(video.id)}
          tabIndex={-1}
          aria-hidden="true"
          className="group/card relative order-1 block overflow-hidden rounded-2xl shadow-pop ring-1 ring-white/15 lg:order-2"
        >
          <Poster src={video.posterUrl} title={video.title} eager className="rounded-2xl" />
          <span className="absolute inset-0 bg-black/10 transition-colors duration-200 group-hover/card:bg-black/25 motion-reduce:transition-none">
            <span className="absolute bottom-2 left-2 grid size-10 place-items-center rounded-full bg-purple/90 text-white shadow-pop backdrop-blur sm:bottom-4 sm:left-4 sm:size-14">
              <Play
                className="ml-0.5 size-5 sm:ml-1 sm:size-7"
                fill="currentColor"
                aria-hidden="true"
              />
            </span>
          </span>
        </Link>
      </div>
    </section>
  );
}

export function HeroSkeleton() {
  return (
    <div role="status" className="dark rounded-3xl bg-(image:--gradient-hero) p-6 sm:p-10 lg:p-14">
      <span className="sr-only">Loading the featured video</span>
      <div className="grid items-center gap-8 lg:grid-cols-[5fr_6fr]">
        <div className="order-2 grid gap-4 lg:order-1">
          <Skeleton className="h-6 w-24 rounded-full bg-white/10" />
          <Skeleton className="h-12 w-4/5 bg-white/10" />
          <Skeleton className="h-4 w-full bg-white/10" />
          <Skeleton className="h-4 w-3/5 bg-white/10" />
          <Skeleton className="mt-2 h-12 w-48 rounded-full bg-white/10" />
        </div>
        <Skeleton className="order-1 aspect-video w-full rounded-2xl bg-white/10 lg:order-2" />
      </div>
    </div>
  );
}
