import { Film, Search, TriangleAlert } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router';
import { AdminPoster } from '@/components/admin/AdminPoster';
import { ReprocessButton, StateBadge } from '@/components/admin/ProcessingStatus';
import { SectionCapsule } from '@/components/library/SectionCapsule';
import { PageHeader } from '@/components/shell/PageHeader';
import { Button } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/empty-state';
import { Input } from '@/components/ui/input';
import { Skeleton } from '@/components/ui/skeleton';
import {
  adminPosterUrl,
  namesToDecide,
  useAdminVideos,
  videoStateOf,
  type AdminVideoRow,
  type VideoFilter,
} from '@/lib/admin';
import { cn } from '@/lib/cn';
import { formatDate } from '@/lib/format';

const FILTERS: { value: VideoFilter; label: string }[] = [
  { value: 'all', label: 'All' },
  { value: 'needs_review', label: 'Needs review' },
  { value: 'processing', label: 'Processing' },
  { value: 'failed', label: 'Failed' },
  { value: 'published', label: 'Published' },
  { value: 'archived', label: 'Archived' },
];

function Row({ video }: { video: AdminVideoRow }) {
  const state = videoStateOf(video);
  const version = video.currentVersion;
  const reviewable = state === 'needs_review' || state === 'new_version_review';
  return (
    <li className="grid gap-4 rounded-3xl border border-border bg-card p-4 shadow-(--shadow-card) sm:grid-cols-[9rem_1fr_auto] sm:items-center">
      <AdminPoster
        src={
          video.currentVersionId && state !== 'processing' && state !== 'failed'
            ? adminPosterUrl(video.currentVersionId)
            : null
        }
        className="w-full sm:w-36"
      />
      <div className="grid min-w-0 gap-2">
        <h2 className="min-w-0 text-lg break-words">
          <Link
            to={`/admin/videos/${video.id}`}
            className="rounded-sm hover:text-link focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
          >
            {video.title}
          </Link>
        </h2>
        <div className="flex flex-wrap items-center gap-2">
          <StateBadge state={state} />
          {video.section &&
          (state === 'published' || state === 'new_version_review' || state === 'archived') ? (
            <SectionCapsule section={video.section} />
          ) : null}
          <span className="text-sm text-muted-foreground tabular-nums">
            {version ? `Version ${version.number} · ` : ''}
            {state === 'needs_review' || state === 'new_version_review'
              ? `${namesToDecide(video.pendingDetections)} · `
              : ''}
            Added {formatDate(video.createdAt)}
          </span>
        </div>
        {state === 'failed' && version?.error ? (
          <p className="text-sm text-danger">{version.error}</p>
        ) : null}
      </div>
      <div className="flex flex-wrap gap-2">
        {reviewable && video.currentVersionId ? (
          <Button asChild size="sm">
            <Link to={`/admin/review/${video.id}?versionId=${video.currentVersionId}`}>
              Review<span className="sr-only">: {video.title}</span>
            </Link>
          </Button>
        ) : null}
        {state === 'failed' && video.currentVersionId ? (
          <ReprocessButton videoId={video.id} versionId={video.currentVersionId} />
        ) : null}
        <Button asChild variant="secondary" size="sm">
          <Link to={`/admin/videos/${video.id}`}>
            Edit<span className="sr-only">: {video.title}</span>
          </Link>
        </Button>
      </div>
    </li>
  );
}

/** Every video, published or not, with the state of its latest version. Refreshes while anything processes. */
export default function VideosPage() {
  const [params, setParams] = useSearchParams();
  const requested = params.get('state');
  const filter: VideoFilter = FILTERS.some((f) => f.value === requested)
    ? (requested as VideoFilter)
    : 'all';
  const [text, setText] = useState('');
  const [query, setQuery] = useState('');
  useEffect(() => {
    const timer = window.setTimeout(() => setQuery(text.trim()), 250);
    return () => window.clearTimeout(timer);
  }, [text]);
  const videos = useAdminVideos(filter, query);

  return (
    <>
      <PageHeader
        title="Videos"
        actions={
          <Button asChild>
            <Link to="/admin/upload">Upload</Link>
          </Button>
        }
      />
      <div className="mb-6 grid gap-4 sm:grid-cols-[1fr_auto] sm:items-center">
        <div role="group" aria-label="Filter by state" className="flex flex-wrap gap-2">
          {FILTERS.map((f) => (
            <button
              key={f.value}
              type="button"
              aria-pressed={filter === f.value}
              onClick={() => {
                const next = new URLSearchParams(params);
                if (f.value === 'all') next.delete('state');
                else next.set('state', f.value);
                setParams(next, { replace: true });
              }}
              className={cn(
                'inline-flex h-10 items-center rounded-full border px-4 text-sm font-medium transition-colors duration-150 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring',
                filter === f.value
                  ? 'border-primary bg-primary text-primary-foreground'
                  : 'border-input bg-card text-foreground hover:border-primary hover:bg-accent',
              )}
            >
              {f.label}
            </button>
          ))}
        </div>
        <div className="relative sm:w-72">
          <Search
            className="pointer-events-none absolute top-1/2 left-4 size-4 -translate-y-1/2 text-muted-foreground"
            aria-hidden="true"
          />
          <Input
            type="search"
            aria-label="Search videos by title"
            placeholder="Search by title"
            value={text}
            onChange={(e) => setText(e.target.value)}
            className="h-10 pl-11"
          />
        </div>
      </div>

      <div aria-live="polite">
        {videos.isPending ? (
          <div className="grid gap-3" role="status">
            <span className="sr-only">Loading videos</span>
            {[0, 1, 2].map((i) => (
              <Skeleton key={i} className="h-28 w-full rounded-3xl" />
            ))}
          </div>
        ) : videos.isError ? (
          <EmptyState
            icon={TriangleAlert}
            title="The videos could not be loaded"
            description="Check your connection, then try again."
            action={<Button onClick={() => void videos.refetch()}>Try again</Button>}
          />
        ) : videos.items.length === 0 ? (
          <EmptyState
            icon={Film}
            title={filter === 'all' && !query ? 'No videos yet' : 'No videos match'}
            description={
              filter === 'all' && !query
                ? 'Upload a video to add it to the library.'
                : 'Try another filter or a different search.'
            }
            action={
              filter === 'all' && !query ? (
                <Button asChild>
                  <Link to="/admin/upload">Upload a video</Link>
                </Button>
              ) : undefined
            }
          />
        ) : (
          <ul className="grid gap-3">
            {videos.items.map((v) => (
              <Row key={v.id} video={v} />
            ))}
          </ul>
        )}
      </div>
      {videos.hasNextPage ? (
        <div className="mt-6 flex justify-center">
          <Button
            variant="secondary"
            loading={videos.isFetchingNextPage}
            onClick={() => void videos.fetchNextPage()}
          >
            Load more
          </Button>
        </div>
      ) : null}
    </>
  );
}
