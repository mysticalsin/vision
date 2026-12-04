import { ChevronUp, Clapperboard } from 'lucide-react';
import { useEffect, useId, useRef, useState } from 'react';
import { Link, useLocation } from 'react-router';
import { canOpenScreenings } from '@/components/shell/nav';
import { Button } from '@/components/ui/button';
import { useMe } from '@/lib/auth';
import { cn } from '@/lib/cn';
import { useReel } from '@/lib/reel';
import { VideoList } from './VideoList';

/** The builder lists the videos itself, so the tray steps aside there. */
const HIDDEN_ON = ['/screenings/new'];

/**
 * The reel, floating at the bottom of every staff page while it holds videos. Collapsed it is a pill ("3 videos in
 * reel", Create screening); expanded it lists the videos to reorder, remove or clear. The reel lives in session
 * storage (see lib/reel.ts), so it follows the user from page to page.
 */
export function ReelTray() {
  const { ids, count, remove, clear, reorder } = useReel();
  const me = useMe();
  const { pathname } = useLocation();
  const [open, setOpen] = useState(false);
  const panelId = useId();
  const toggle = useRef<HTMLButtonElement>(null);

  // An emptied reel closes the panel, so the next video starts collapsed.
  useEffect(() => {
    if (count === 0) setOpen(false);
  }, [count]);

  if (count === 0 || HIDDEN_ON.includes(pathname)) return null;

  const noun = count === 1 ? 'video' : 'videos';
  return (
    <section
      aria-label="Reel"
      onKeyDown={(e) => {
        if (e.key === 'Escape' && open) {
          setOpen(false);
          toggle.current?.focus();
        }
      }}
      className="pointer-events-none fixed inset-x-0 bottom-0 z-40 flex justify-end px-3 pb-3 sm:px-6 sm:pb-5 lg:pl-[calc(16rem+1.5rem)] lg:pr-8"
    >
      <div className="pointer-events-auto ml-auto flex w-[min(36rem,calc(100%-8.5rem))] flex-col gap-2">
        {open ? (
          <div
            id={panelId}
            className="vx-pop grid gap-3 rounded-3xl border border-border bg-card p-3 text-card-foreground shadow-pop sm:p-4"
          >
            <div className="flex items-center justify-between gap-3 px-1">
              <h2 className="text-base font-medium">Your reel</h2>
              <Button variant="ghost" size="sm" onClick={clear}>
                Clear reel
              </Button>
            </div>
            <div className="max-h-[min(24rem,50dvh)] overflow-y-auto pr-0.5">
              <VideoList
                ids={ids}
                label="Videos in reel"
                removeFrom="from reel"
                compact
                onReorder={reorder}
                onRemove={remove}
              />
            </div>
          </div>
        ) : null}

        <div className="flex items-center gap-2 rounded-full bg-(image:--gradient-impact) p-1.5 pl-2 text-white shadow-pop">
          <button
            ref={toggle}
            type="button"
            aria-expanded={open}
            aria-controls={open ? panelId : undefined}
            onClick={() => setOpen((v) => !v)}
            className="inline-flex h-10 min-w-0 flex-1 items-center gap-2.5 rounded-full px-3 text-left text-sm font-medium transition-colors hover:bg-white/10 focus-visible:outline-2 focus-visible:outline-offset-0 focus-visible:outline-yellow"
          >
            <Clapperboard className="size-4 shrink-0" aria-hidden="true" />
            <span className="truncate">
              {count} {noun} in reel
            </span>
            <ChevronUp
              className={cn(
                'ml-auto size-4 shrink-0 transition-transform duration-200 motion-reduce:transition-none',
                open && 'rotate-180',
              )}
              aria-hidden="true"
            />
          </button>
          {canOpenScreenings(me.data?.sections) ? (
            <Button
              asChild
              size="sm"
              className="h-10 bg-yellow px-5 text-ink hover:bg-yellow hover:brightness-95 focus-visible:outline-white"
            >
              <Link to="/screenings/new">Create screening</Link>
            </Button>
          ) : null}
        </div>
      </div>
    </section>
  );
}
