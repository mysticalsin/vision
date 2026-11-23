import type { LucideIcon } from 'lucide-react';
import type { ReactNode } from 'react';
import { cn } from '@/lib/cn';

export interface EmptyStateProps {
  icon?: LucideIcon;
  title: string;
  /** 1 when this title is the page heading. */
  level?: 1 | 2;
  /** Say what happens next: empty states point at the next action. */
  description?: string;
  action?: ReactNode;
  className?: string;
}

export function EmptyState({
  icon: Icon,
  title,
  level = 2,
  description,
  action,
  className,
}: EmptyStateProps) {
  const Title = level === 1 ? 'h1' : 'h2';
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
      <Title className="text-lg font-medium text-heading">{title}</Title>
      {description ? (
        <p className="mt-2 max-w-md text-sm text-muted-foreground">{description}</p>
      ) : null}
      {action ? <div className="mt-6">{action}</div> : null}
    </div>
  );
}
