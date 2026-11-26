import { cn } from '@/lib/cn';

/**
 * Customer names on one line. Names may be cut off. `+N more` stays on the line,
 * outside the ellipsis, so a narrow card cannot hide how many names were left out.
 */
export function CustomerLine({
  video,
  className,
}: {
  video: { customers: readonly { name: string }[]; customerOverflow?: number };
  className?: string;
}) {
  const names = video.customers.map((customer) => customer.name).join(', ');
  const extra = video.customerOverflow ?? 0;
  if (!names && extra <= 0) return null;
  return (
    <span className={cn('flex min-w-0 items-baseline', className)}>
      {names ? <span className="min-w-0 truncate">{names}</span> : null}
      {extra > 0 ? <span className="shrink-0">{`${names ? ', ' : ''}+${extra} more`}</span> : null}
    </span>
  );
}
