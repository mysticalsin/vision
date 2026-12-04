import type { ReactNode } from 'react';
import { Link, useNavigate } from 'react-router';
import { FlaggedBadge, StatusBadge } from '@/components/share/StatusBadge';
import { When } from '@/components/share/When';
import { Skeleton } from '@/components/ui/skeleton';
import { canOpenScreenings } from '@/components/shell/nav';
import { useMe } from '@/lib/auth';
import { cn } from '@/lib/cn';
import { formatNumber } from '@/lib/format';
import type { ListStatus, ShareListItem } from '@/lib/shares';

export const STATUS_TABS: { value: ListStatus; label: string }[] = [
  { value: 'active', label: 'Active' },
  { value: 'expired', label: 'Expired' },
  { value: 'revoked', label: 'Revoked' },
  { value: 'all', label: 'All' },
];

export const STATUS_EMPTY: Record<ListStatus, { title: string; description: string }> = {
  active: {
    title: 'No active screenings',
    description: 'Pick videos in the library, add them to your reel and create a screening.',
  },
  expired: {
    title: 'No expired screenings',
    description: 'Screenings appear here once their expiry date has passed.',
  },
  revoked: {
    title: 'No revoked screenings',
    description: 'Screenings you revoke appear here. Their links stop working straight away.',
  },
  all: {
    title: 'No screenings yet',
    description: 'Pick videos in the library, add them to your reel and create a screening.',
  },
};

export const isStatus = (v: string | null): v is ListStatus =>
  STATUS_TABS.some((t) => t.value === v);

function Expiry({ item }: { item: ShareListItem }) {
  if (item.revokedAt !== null) return <span className="text-muted-foreground">Revoked</span>;
  if (item.expiresAt === null) return <span>Never</span>;
  return <When ms={item.expiresAt} />;
}

const head =
  'px-4 py-3 text-left text-xs font-medium uppercase tracking-wide text-muted-foreground';
const num = 'hidden px-4 py-4 text-right tabular-nums md:table-cell';

export function ShareTable({
  items,
  showOwner,
  renderAction,
}: {
  items: ShareListItem[];
  showOwner: boolean;
  /** An extra last column (for example a row action); the heading is "Actions". */
  renderAction?: (item: ShareListItem) => ReactNode;
}) {
  const navigate = useNavigate();
  const open = canOpenScreenings(useMe().data?.sections);
  return (
    <div className="overflow-hidden rounded-3xl border border-border bg-card shadow-card">
      <table className="w-full border-collapse text-sm">
        <caption className="sr-only">Screenings</caption>
        <thead>
          <tr className="border-b border-border bg-muted/40">
            <th scope="col" className={head}>
              Screening
            </th>
            <th scope="col" className={cn(head, 'hidden text-right md:table-cell')}>
              Videos
            </th>
            <th scope="col" className={cn(head, 'hidden text-right md:table-cell')}>
              Viewers
            </th>
            <th scope="col" className={cn(head, 'hidden text-right md:table-cell')}>
              Opens
            </th>
            <th scope="col" className={cn(head, 'hidden text-right md:table-cell')}>
              Plays
            </th>
            <th scope="col" className={cn(head, 'hidden lg:table-cell')}>
              Created
            </th>
            <th scope="col" className={head}>
              Expires
            </th>
            <th scope="col" className={head}>
              Status
            </th>
            {renderAction ? (
              <th scope="col" className={cn(head, 'text-right')}>
                Actions
              </th>
            ) : null}
          </tr>
        </thead>
        <tbody>
          {items.map((s) => (
            <tr
              key={s.id}
              onClick={(e) => {
                if (!open) return;
                // The title link is the real control; the rest of the row is a bigger target for the mouse.
                if ((e.target as HTMLElement).closest('a,button')) return;
                void navigate(`/screenings/${s.id}`);
              }}
              className={cn(
                'border-b border-border transition-colors last:border-0',
                open && 'cursor-pointer hover:bg-accent/50',
              )}
            >
              {/* max-w-0 lets a long name truncate. Chrome otherwise collapses two short
                  names to one stub. The minimum applies only where the row still fits:
                  below the Created column, and again from xl up. */}
              <th
                scope="row"
                className="max-w-0 px-4 py-4 text-left font-normal max-lg:min-w-48 xl:min-w-48"
              >
                {open ? (
                  <Link
                    to={`/screenings/${s.id}`}
                    className="block truncate text-base font-medium text-heading no-underline hover:underline"
                  >
                    {s.title}
                  </Link>
                ) : (
                  <span className="block truncate text-base font-medium text-heading">
                    {s.title}
                  </span>
                )}
                <p className="mt-0.5 truncate text-xs text-muted-foreground md:hidden">
                  {s.itemCount} {s.itemCount === 1 ? 'video' : 'videos'} ·{' '}
                  {formatNumber(s.viewerCount)} {s.viewerCount === 1 ? 'viewer' : 'viewers'} ·{' '}
                  {formatNumber(s.opens)} {s.opens === 1 ? 'open' : 'opens'}
                </p>
                {showOwner ? (
                  <p className="mt-0.5 truncate text-xs text-muted-foreground">
                    By {s.createdBy.name ?? 'Unknown'}
                  </p>
                ) : null}
              </th>
              <td className={num}>{formatNumber(s.itemCount)}</td>
              <td className={num}>{formatNumber(s.viewerCount)}</td>
              <td className={num}>{formatNumber(s.opens)}</td>
              <td className={num}>{formatNumber(s.plays)}</td>
              <td className="hidden px-4 py-4 text-muted-foreground lg:table-cell">
                <When ms={s.createdAt} />
              </td>
              <td className="whitespace-nowrap px-4 py-4">
                <Expiry item={s} />
              </td>
              <td className="px-4 py-4">
                <div className="flex flex-wrap items-center gap-1.5">
                  <StatusBadge status={s.status} />
                  {s.flaggedAt !== null ? <FlaggedBadge /> : null}
                </div>
              </td>
              {renderAction ? <td className="px-4 py-4 text-right">{renderAction(s)}</td> : null}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function ListSkeleton() {
  return (
    <div role="status" className="grid gap-3">
      <span className="sr-only">Loading screenings</span>
      {[0, 1, 2, 3].map((i) => (
        <Skeleton key={i} className="h-16 w-full rounded-2xl" />
      ))}
    </div>
  );
}
