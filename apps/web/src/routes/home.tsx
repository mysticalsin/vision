import { Clapperboard, TriangleAlert } from 'lucide-react';
import { Link, Navigate } from 'react-router';
import { Hero, HeroSkeleton } from '@/components/library/Hero';
import { RailSkeleton, VideoRail } from '@/components/library/Rail';
import { Button } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/empty-state';
import { firstPlace } from '@/components/shell/nav';
import { useMe } from '@/lib/auth';
import { useTaxonomy, useVideoList, type ListOptions, type Term } from '@/lib/library';

const RAIL_SIZE = 12;

function emptyLibraryCue(sections: readonly string[]): {
  description: string;
  action?: { href: string; label: string };
} {
  if (sections.includes('platform.admin')) {
    return {
      description:
        'Upload a finished video, review what was found, then publish it to the library.',
      action: { href: '/admin/upload', label: 'Upload a video' },
    };
  }
  if (sections.includes('shares')) {
    return {
      description:
        'Nothing is published yet. You can open your screenings, and videos show up here after an admin publishes them.',
      action: { href: '/screenings', label: 'Go to my screenings' },
    };
  }
  if (sections.includes('knowledge')) {
    return {
      description:
        'Nothing is published yet. You can open Knowledge, and videos show up here after an admin publishes them.',
      action: { href: '/knowledge', label: 'Open Knowledge' },
    };
  }
  if (sections.includes('bid')) {
    return {
      description:
        'Nothing is published yet. You can open the bid pipeline, and videos show up here after an admin publishes them.',
      action: { href: '/bids', label: 'Open the bid pipeline' },
    };
  }
  return { description: 'Nothing is published yet. Ask an admin to publish a video.' };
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
  } else if (!featured) {
    const cue = emptyLibraryCue(me.data?.sections ?? []);
    top = (
      <EmptyState
        icon={Clapperboard}
        title="No videos yet"
        description={cue.description}
        action={
          cue.action ? (
            <Button asChild>
              <Link to={cue.action.href}>{cue.action.label}</Link>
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
