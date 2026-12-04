import { ChartColumn, Film, ListChecks, Loader2, MonitorPlay, TriangleAlert } from 'lucide-react';
import { Link } from 'react-router';
import { PageHeader } from '@/components/shell/PageHeader';
import { Button } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/empty-state';
import { Skeleton } from '@/components/ui/skeleton';
import { actionLabel, useSummary } from '@/lib/admin';
import { formatDateTime, formatNumber } from '@/lib/format';

const TILES = [
  { key: 'needsReview', label: 'Needs review', to: '/admin/review', Icon: ListChecks },
  { key: 'processing', label: 'Processing', to: '/admin/videos?state=processing', Icon: Loader2 },
  { key: 'failed', label: 'Failed', to: '/admin/videos?state=failed', Icon: TriangleAlert },
  { key: 'published', label: 'Published', to: '/admin/videos?state=published', Icon: Film },
  {
    key: 'screeningsActive',
    label: 'Screenings active',
    to: '/admin/screenings',
    Icon: MonitorPlay,
  },
] as const;

/** Processing, review and sharing at a glance, with the latest actions. */
export default function DashboardPage() {
  const summary = useSummary();
  const failed = summary.isError;
  const tiles = (
    <section aria-label="Totals" className="grid gap-4 sm:grid-cols-2 xl:grid-cols-5">
      {TILES.map(({ key, label, to, Icon }) => (
        <Link
          key={key}
          to={to}
          className="group grid gap-4 rounded-3xl border border-border bg-card p-5 shadow-(--shadow-card) transition-[border-color,transform] duration-150 hover:border-primary focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring motion-reduce:transition-none"
        >
          <span className="flex items-center gap-2 text-sm font-medium text-muted-foreground">
            <Icon className="size-4" aria-hidden="true" />
            {label}
          </span>
          {failed ? (
            <span className="flex min-h-10 items-center text-sm font-medium text-danger">
              Not available
            </span>
          ) : summary.data ? (
            <span className="text-4xl font-bold text-heading tabular-nums">
              {formatNumber(summary.data.counts[key])}
            </span>
          ) : (
            <Skeleton className="h-10 w-16" />
          )}
        </Link>
      ))}
    </section>
  );
  const activity = (
    <section aria-labelledby="activity-title" className="mt-10 grid gap-4">
      <h2 id="activity-title" className="text-xl">
        Recent activity
      </h2>
      {failed ? (
        <EmptyState
          icon={TriangleAlert}
          title="The dashboard could not be loaded"
          description="Check your connection, then try again."
          action={
            <Button onClick={() => void summary.refetch()} loading={summary.isFetching}>
              Try again
            </Button>
          }
        />
      ) : summary.isPending ? (
        <div role="status" className="grid gap-3">
          <span className="sr-only">Loading recent activity</span>
          {[0, 1, 2].map((i) => (
            <Skeleton key={i} className="h-14 w-full rounded-2xl" />
          ))}
        </div>
      ) : summary.data && summary.data.recentActivity.length === 0 ? (
        <EmptyState
          icon={ChartColumn}
          title="Nothing to report yet"
          description="Activity appears here once videos are uploaded and shared."
        />
      ) : (
        <ol className="grid divide-y divide-border overflow-hidden rounded-3xl border border-border bg-card">
          {(summary.data?.recentActivity ?? []).map((a) => (
            <li
              key={a.id}
              className="flex flex-wrap items-baseline justify-between gap-2 px-5 py-3.5"
            >
              <span className="text-base">
                <span className="font-medium text-heading">{a.actorName ?? 'Vision'}</span>{' '}
                {actionLabel(a.action)}
              </span>
              <time
                dateTime={new Date(a.at).toISOString()}
                className="text-sm text-muted-foreground tabular-nums"
              >
                {formatDateTime(a.at)}
              </time>
            </li>
          ))}
        </ol>
      )}
    </section>
  );
  return (
    <>
      <PageHeader title="Dashboard" />
      {failed ? (
        <div role="alert">
          {tiles}
          {activity}
        </div>
      ) : (
        <>
          {tiles}
          {activity}
        </>
      )}
    </>
  );
}
