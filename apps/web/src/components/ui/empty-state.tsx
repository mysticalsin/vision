import type { LucideIcon } from 'lucide-react';
import { useEffect, useRef, type ReactNode } from 'react';
import { cn } from '@/lib/cn';

export interface EmptyStateProps {
  icon?: LucideIcon;
  title: string;
  /** 1 when this title is the page heading. */
  level?: 1 | 2;
  /** Move focus to the title after it mounts. The title is focusable but stays out of the tab order. */
  focusTitle?: boolean;
  /**
   * Changes when the route changes. The same empty state can stay mounted across two denied
   * pages, and focus has to move on each of them.
   */
  focusKey?: string;
  /** Say what happens next: empty states point at the next action. */
  description?: string;
  action?: ReactNode;
  className?: string;
}

export function EmptyState({
  icon: Icon,
  title,
  level = 2,
  focusTitle = false,
  focusKey,
  description,
  action,
  className,
}: EmptyStateProps) {
  const Title = level === 1 ? 'h1' : 'h2';
  const titleRef = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    if (!focusTitle) return;
    // A click leaves the browser in pointer modality. focus() without this option
    // moves focus and matches :focus, but not :focus-visible, so the ring stays hidden.
    const frame = requestAnimationFrame(() => titleRef.current?.focus({ focusVisible: true }));
    return () => cancelAnimationFrame(frame);
  }, [focusTitle, focusKey]);
  return (
    <div
      className={cn(
        'flex flex-col items-center rounded-3xl border border-dashed border-border bg-card/60 px-6 py-14 text-center',
        className,
      )}
    >
      {Icon ? (
        <span className="mb-5 inline-flex h-14 w-24 items-center justify-center rounded-full bg-accent text-accent-foreground">
          <Icon className="size-6" aria-hidden="true" />
        </span>
      ) : null}
      <Title
        ref={titleRef}
        tabIndex={focusTitle ? -1 : undefined}
        className={cn(
          'text-lg font-medium text-heading',
          focusTitle &&
            'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring',
        )}
      >
        {title}
      </Title>
      {description ? (
        <p className="mt-2 max-w-md text-sm text-muted-foreground">{description}</p>
      ) : null}
      {action ? <div className="mt-6">{action}</div> : null}
    </div>
  );
}
