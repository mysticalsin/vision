import { Play, Search, SearchX, TriangleAlert } from 'lucide-react';
import { useEffect, useId, useState } from 'react';
import { Link, useSearchParams } from 'react-router';
import { Poster } from '@/components/library/Poster';
import { SectionCapsule } from '@/components/library/SectionCapsule';
import { PageHeader } from '@/components/shell/PageHeader';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/empty-state';
import { Skeleton } from '@/components/ui/skeleton';
import { formatDuration } from '@/lib/format';
import { highlightSegments } from '@/lib/highlight';
import { customerLine, useSearch, videoPath, type SearchHit } from '@/lib/library';

/** Wait this long after the last keystroke before searching. */
export const SEARCH_DEBOUNCE_MS = 300;

const KIND_LABEL: Record<string, string> = {
  transcript: 'Said in the video',
  ocr: 'Shown on screen',
  summary: 'From the summary',
};

/** The text with the query's words in `<mark>`: built as elements, never as HTML. */
function Highlighted({ text, query }: { text: string; query: string }) {
  return (
    <>
      {highlightSegments(text, query).map((part, i) =>
        part.hit ? (
          <mark key={i} className="rounded bg-purple-soft px-0.5 font-medium text-ink">
            {part.text}
          </mark>
        ) : (
          <span key={i}>{part.text}</span>
        ),
      )}
    </>
  );
}

function ResultCard({ hit, query }: { hit: SearchHit; query: string }) {
  const { video } = hit;
  const customers = customerLine(video);
  const jump = hit.ms !== null && hit.kind !== 'summary';
  return (
    <article className="grid gap-4 rounded-3xl border border-border bg-card p-4 shadow-card sm:grid-cols-[14rem_minmax(0,1fr)] sm:p-5">
      <Link
        to={videoPath(video.id)}
        tabIndex={-1}
        aria-hidden="true"
        className="group/card block self-start overflow-hidden rounded-2xl"
      >
        <Poster src={video.posterUrl} title={video.title} durationMs={video.durationMs} />
      </Link>
      <div className="grid min-w-0 content-start gap-3">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <SectionCapsule section={video.section} />
          {video.serviceLine ? (
            <span className="text-xs font-medium text-muted-foreground">
              {video.serviceLine.name}
            </span>
          ) : null}
        </div>
        <h2 className="text-xl leading-snug">
          <Link to={videoPath(video.id)} className="text-heading no-underline hover:underline">
            {video.title}
          </Link>
        </h2>
        {customers ? <p className="text-sm text-muted-foreground">{customers}</p> : null}
        <p className="text-base leading-relaxed text-foreground">
          <Highlighted text={hit.snippet} query={query} />
        </p>
        <div className="flex flex-wrap items-center gap-3">
          {jump ? (
            <Button asChild size="sm">
              <Link to={videoPath(video.id, hit.ms)}>
                <Play fill="currentColor" aria-hidden="true" />
                Jump to {formatDuration((hit.ms ?? 0) / 1000)}
                <span className="sr-only"> in {video.title}</span>
              </Link>
            </Button>
          ) : null}
          <Badge>{KIND_LABEL[hit.kind] ?? 'Match'}</Badge>
        </div>
      </div>
    </article>
  );
}

function ResultsSkeleton() {
  return (
    <div role="status" className="grid gap-4">
      <span className="sr-only">Searching</span>
      {[0, 1, 2].map((i) => (
        <div
          key={i}
          aria-hidden="true"
          className="grid gap-4 rounded-3xl border border-border bg-card p-5 sm:grid-cols-[14rem_1fr]"
        >
          <Skeleton className="aspect-video rounded-2xl" />
          <div className="grid content-start gap-3">
            <Skeleton className="h-5 w-24 rounded-full" />
            <Skeleton className="h-6 w-2/3" />
            <Skeleton className="h-4 w-full" />
            <Skeleton className="h-4 w-4/5" />
          </div>
        </div>
      ))}
    </div>
  );
}

/** Natural-language search across what is said, shown and written in the videos, with jump-to-timestamp. */
export default function SearchPage() {
  const [params, setParams] = useSearchParams();
  const q = (params.get('q') ?? '').trim();
  const inputId = useId();
  const [text, setText] = useState(params.get('q') ?? '');

  // The top bar (or a link) changed the URL: show that text.
  useEffect(() => {
    setText((current) => (current.trim() === q ? current : q));
  }, [q]);

  // Typing here searches 300 ms after the last keystroke. `replace` keeps Back from stepping through every query.
  useEffect(() => {
    const next = text.trim();
    if (next === q) return;
    const timer = setTimeout(() => {
      setParams(next ? { q: next } : {}, { replace: true });
    }, SEARCH_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [text, q, setParams]);

  const search = useSearch(q);
  const hits = search.data ?? [];

  let body;
  if (q === '') {
    body = (
      <EmptyState
        icon={Search}
        title="Search the library"
        description="Describe what you are looking for: a topic, a customer, a phrase said in a video."
      />
    );
  } else if (search.isPending) {
    body = <ResultsSkeleton />;
  } else if (search.isError) {
    body = (
      <EmptyState
        icon={TriangleAlert}
        title="Search is not available"
        description="Check your connection, then try again."
        action={<Button onClick={() => void search.refetch()}>Try again</Button>}
      />
    );
  } else if (hits.length === 0) {
    body = (
      <EmptyState
        icon={SearchX}
        title={`No videos match “${q}”`}
        description="Try fewer or different words, or describe the topic instead of an exact phrase."
      />
    );
  } else {
    body = (
      <div className={search.isPlaceholderData ? 'opacity-60 transition-opacity' : undefined}>
        <ol className="grid gap-4">
          {hits.map((hit) => (
            <li key={hit.video.id}>
              <ResultCard hit={hit} query={q} />
            </li>
          ))}
        </ol>
      </div>
    );
  }

  return (
    <>
      <PageHeader
        title="Search"
        description="Find a video by what is said, shown or written in it."
      />
      <form
        onSubmit={(e) => {
          e.preventDefault();
          const next = text.trim();
          setParams(next ? { q: next } : {}, { replace: true });
        }}
        className="relative mb-6 max-w-2xl"
      >
        <label htmlFor={inputId} className="sr-only">
          Search for videos
        </label>
        <Search
          className="pointer-events-none absolute top-1/2 left-5 size-5 -translate-y-1/2 text-muted-foreground"
          aria-hidden="true"
        />
        <input
          id={inputId}
          type="search"
          value={text}
          onChange={(e) => setText(e.target.value)}
          placeholder="Try “how invoices are matched”"
          autoComplete="off"
          className="h-14 w-full rounded-full border border-input bg-card pr-5 pl-13 text-base text-foreground shadow-card placeholder:text-muted-foreground"
        />
      </form>
      {q !== '' && search.isSuccess ? (
        <p
          role="status"
          aria-live="polite"
          className="mb-4 text-sm font-medium text-muted-foreground"
        >
          {hits.length === 0
            ? 'No results'
            : `${hits.length} ${hits.length === 1 ? 'video' : 'videos'} for “${q}”`}
        </p>
      ) : null}
      {body}
    </>
  );
}
