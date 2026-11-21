import { Check, Plus, Search } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Poster } from '@/components/library/Poster';
import { SectionCapsule } from '@/components/library/SectionCapsule';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Skeleton } from '@/components/ui/skeleton';
import { useSearch, useVideoList, type VideoCard } from '@/lib/library';
import { MAX_REEL } from '@/lib/reel';
import { SEARCH_SCOPE } from '@/lib/search-scope';

/** Inline library search for the builder: the newest videos until you type, then search hits. */
export function VideoPicker({
  selected,
  onAdd,
}: {
  selected: readonly string[];
  onAdd: (id: string) => void;
}) {
  const [text, setText] = useState('');
  const [query, setQuery] = useState('');
  useEffect(() => {
    const timer = window.setTimeout(() => setQuery(text.trim()), 250);
    return () => window.clearTimeout(timer);
  }, [text]);

  const latest = useVideoList({ limit: 12 }, query === '');
  const found = useSearch(query);
  const pending = query === '' ? latest.isPending : found.isPending;
  const cards: VideoCard[] =
    query === ''
      ? (latest.data?.items ?? [])
      : [...new Map((found.data ?? []).map((h) => [h.video.id, h.video])).values()];
  const full = selected.length >= MAX_REEL;

  return (
    <div className="grid gap-4 rounded-2xl border border-border bg-background p-4">
      <div className="relative">
        <Search
          className="pointer-events-none absolute left-4 top-1/2 size-4 -translate-y-1/2 text-muted-foreground"
          aria-hidden="true"
        />
        <Input
          type="search"
          aria-label="Search the library"
          placeholder={SEARCH_SCOPE}
          value={text}
          onChange={(e) => setText(e.target.value)}
          className="pl-11"
        />
      </div>
      {full ? (
        <p className="text-sm text-muted-foreground">
          A screening holds up to {MAX_REEL} videos. Remove one to add another.
        </p>
      ) : null}
      <div aria-live="polite" className="grid gap-2">
        {pending ? (
          [0, 1, 2].map((i) => <Skeleton key={i} className="h-16 w-full rounded-2xl" />)
        ) : cards.length === 0 ? (
          <p className="py-4 text-center text-sm text-muted-foreground">
            {query ? `No videos match “${query}”.` : 'The library has no videos yet.'}
          </p>
        ) : (
          <ul className="grid gap-2">
            {cards.map((video) => {
              const added = selected.includes(video.id);
              return (
                <li
                  key={video.id}
                  className="flex items-center gap-3 rounded-2xl border border-border bg-card p-2 pr-3"
                >
                  <Poster
                    src={video.posterUrl}
                    title={video.title}
                    className="w-24 shrink-0 rounded-lg"
                  />
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-sm font-medium text-foreground">{video.title}</p>
                    <div className="mt-1 flex items-center gap-2">
                      <SectionCapsule section={video.section} />
                      {video.customers.length > 0 ? (
                        <span className="truncate text-xs text-muted-foreground">
                          {video.customers.map((c) => c.name).join(', ')}
                        </span>
                      ) : null}
                    </div>
                  </div>
                  <Button
                    size="sm"
                    variant={added ? 'ghost' : 'secondary'}
                    disabled={added || full}
                    onClick={() => onAdd(video.id)}
                    aria-label={`${added ? 'Added' : 'Add'} ${video.title}`}
                  >
                    {added ? <Check aria-hidden="true" /> : <Plus aria-hidden="true" />}
                    {added ? 'Added' : 'Add'}
                  </Button>
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </div>
  );
}
