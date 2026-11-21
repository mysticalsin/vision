import { useQuery } from '@tanstack/react-query';
import { Clapperboard, ListChecks, TriangleAlert } from 'lucide-react';
import { Link, Navigate } from 'react-router';
import { Hero, HeroSkeleton } from '@/components/library/Hero';
import { RailSkeleton, VideoRail } from '@/components/library/Rail';
import { Button } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/empty-state';
import { firstPlace } from '@/components/shell/nav';
import { api } from '@/lib/api';
import { useMe } from '@/lib/auth';
import { useTaxonomy, useVideoList, type ListOptions, type Term } from '@/lib/library';

const RAIL_SIZE = 12;

/** True when the caller can see a video that is not in the published library yet. */
function useUnpublished(enabled: boolean) {
  return useQuery({
    queryKey: ['library', 'unpublished'],
    enabled,
    queryFn: async ({ signal }) => {
      const [queue, processing, needsReview] = await Promise.all([
        api<{ items: unknown[] }>('/api/admin/review-queue', { signal }),
        api<{ items: unknown[] }>('/api/admin/videos?versionStatus=processing&limit=1', { signal }),
        api<{ items: unknown[] }>('/api/admin/videos?status=needs_review&limit=1', { signal }),
      ]);
      return queue.items.length > 0 || processing.items.length > 0 || needsReview.items.length > 0;
    },
  });
}

/** A rail that shows nothing when there is nothing to show (an empty service line, an empty section). */
function ListRail({
  title,
  href,
  options,
  skip = 0,
}: {
  title: string;
  href?: string;
  options: ListOptions;
  /** Videos already shown elsewhere on the page (the hero). */
  skip?: number;
}) {
  const list = useVideoList({ ...options, limit: RAIL_SIZE + skip });
  if (list.isPending) return <RailSkeleton label={title} />;
  const videos = list.data?.items.slice(skip) ?? [];
  if (videos.length === 0) return null;
  return <VideoRail title={title} videos={videos} {...(href ? { href } : {})} />;
}

function ServiceLineRail({ term }: { term: Term }) {
  return <ListRail title={term.name} options={{ filters: { serviceLine: term.id } }} />;
}

/** The library: the latest video as a featured hero, then rails by recency, service line and section. */
export default function HomePage() {
  const me = useMe();
  const sections = me.data?.sections ?? [];
  const library = { enabled: sections.includes('videos') };
  const place = me.data && !library.enabled ? firstPlace(sections) : null;
  const latest = useVideoList({ limit: 1 }, library.enabled);
  const taxonomy = useTaxonomy(library.enabled);
  const featured = latest.data?.items[0];
  const canReview = me.data?.sections?.includes('platform.admin') === true;
  const libraryEmpty = library.enabled && latest.isSuccess && !featured;
  const unpublished = useUnpublished(libraryEmpty && canReview);

  let top;
  if (me.isPending || (library.enabled && latest.isPending)) {
    top = <HeroSkeleton />;
  } else if (!library.enabled) {
    top = null;
  } else if (latest.isError) {
    top = (
      <EmptyState
        icon={TriangleAlert}
        title="The library could not be loaded"
        description="Check your connection, then try again."
        action={<Button onClick={() => void latest.refetch()}>Try again</Button>}
      />
    );
  } else if (!featured && canReview && unpublished.isPending) {
    top = <HeroSkeleton />;
  } else if (!featured && unpublished.data) {
    top = (
      <EmptyState
        icon={ListChecks}
        title="Waiting for review"
        description="A video is waiting for review. It appears in the library once it is published."
        action={
          <Button asChild>
            <Link to="/admin/review">Review queue</Link>
          </Button>
        }
      />
    );
  } else if (!featured) {
    top = (
      <EmptyState
        icon={Clapperboard}
        title="No videos yet"
        description={
          canReview
            ? 'Upload a final-cut video, review what Vision detected, then publish it to the library.'
            : 'Videos appear here once an admin has published them.'
        }
        action={
          canReview ? (
            <Button asChild>
              <Link to="/admin/upload">Upload a video</Link>
            </Button>
          ) : undefined
        }
      />
    );
  } else {
    top = <Hero video={featured} />;
  }

  // A person without the library is sent to their first section, such as /bids.
  if (place) return <Navigate to={place} replace />;

  return (
    <>
      <h1 className="sr-only">{library.enabled ? 'Library' : 'No access yet'}</h1>
      {!library.enabled && me.data ? (
        <EmptyState
          icon={Clapperboard}
          title="No access yet"
          description="Ask an admin to assign you a role."
        />
      ) : (
        top
      )}
      {library.enabled && featured ? (
        <div className="mt-12 grid gap-10">
          <ListRail title="Latest" options={{}} skip={1} />
          {(taxonomy.data?.serviceLines ?? []).map((term) => (
            <ServiceLineRail key={term.id} term={term} />
          ))}
          <ListRail title="Customers" href="/customers" options={{ section: 'customers' }} />
          <ListRail title="Anonymised" href="/anonymised" options={{ section: 'anonymised' }} />
        </div>
      ) : null}
    </>
  );
}
