import {
  ChartColumn,
  Clock,
  Eye,
  Film,
  Forward,
  MonitorPlay,
  Play,
  Share2,
  Users,
  type LucideIcon,
} from 'lucide-react';
import {
  analyticsViewEvent,
  applyTransition,
  initialDataView,
  transitionDataView,
  type DataViewState,
  type TransitionLog,
} from '@vision/core';
import { useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router';
import { RankedList } from '@/components/admin/RankedList';
import { screeningsHref } from '@/components/shell/nav';
import { When } from '@/components/share/When';
import { PageHeader } from '@/components/shell/PageHeader';
import { Button } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/empty-state';
import { Skeleton } from '@/components/ui/skeleton';
import { useMe } from '@/lib/auth';
import { cn } from '@/lib/cn';
import { formatNumber, formatUtcMinute, formatWatchTime } from '@/lib/format';
import { useGlobalAnalytics, type GlobalAnalytics, type Period } from '@/lib/portal';

const PERIODS: { value: Period; label: string }[] = [
  { value: 30, label: '30 days' },
  { value: 90, label: '90 days' },
  { value: 365, label: '365 days' },
];

const isPeriod = (n: number): n is Period => PERIODS.some((p) => p.value === n);

interface Tile {
  label: string;
  Icon: LucideIcon;
  value: (t: GlobalAnalytics['totals']) => string;
  /** Snapshot at the request, an event total, or a first-verification total. */
  kind: 'snapshot' | 'window' | 'firstVerified';
}

const SNAPSHOTS: Tile[] = [
  {
    label: 'Published videos',
    Icon: Film,
    value: (t) => formatNumber(t.publishedVideos),
    kind: 'snapshot',
  },
  {
    label: 'Active screenings',
    Icon: MonitorPlay,
    value: (t) => formatNumber(t.activeScreenings),
    kind: 'snapshot',
  },
];

const WINDOW: Tile[] = [
  {
    label: 'Screenings created',
    Icon: Share2,
    value: (t) => formatNumber(t.screeningsCreated),
    kind: 'window',
  },
  {
    label: 'New viewers',
    Icon: Users,
    value: (t) => formatNumber(t.viewers),
    kind: 'firstVerified',
  },
  { label: 'Opens', Icon: Eye, value: (t) => formatNumber(t.opens), kind: 'window' },
  { label: 'Plays', Icon: Play, value: (t) => formatNumber(t.plays), kind: 'window' },
  { label: 'Watch time', Icon: Clock, value: (t) => formatWatchTime(t.watchedMs), kind: 'window' },
  {
    label: 'New forwards',
    Icon: Forward,
    value: (t) => formatNumber(t.forwards),
    kind: 'firstVerified',
  },
];

function tileCaption(tile: Tile, data: GlobalAnalytics | undefined): string {
  const when = data ? formatUtcMinute(data.now) : null;
  const days = data?.days;
  if (tile.kind === 'snapshot') {
    return when
      ? `Count of the library at ${when}.`
      : 'Snapshot of the library when the figures are read.';
  }
  const period = days ? `these ${days} days` : 'the period';
  if (tile.label === 'Opens') return `Times a screening was opened in ${period}.`;
  if (tile.label === 'Plays') return `Times a video was played (plays) in ${period}.`;
  if (tile.label === 'Watch time') return `Time watched in ${period}.`;
  if (tile.label === 'Screenings created') return `Screenings created in ${period}.`;
  if (tile.label === 'New viewers') {
    return `People who confirmed their email for the first time in ${period}.`;
  }
  if (tile.label === 'New forwards') {
    return `People who confirmed a forwarded link for the first time in ${period}.`;
  }
  return `Count in ${period}.`;
}

const dataViewLog: TransitionLog = (event, data) => {
  console.warn(event, data);
};

function ScreeningLink({ href, title }: { href: string | null; title: string }) {
  if (!href) return <span className="text-heading">{title}</span>;
  return (
    <Link to={href} className="text-heading hover:underline">
      {title}
    </Link>
  );
}

function periodLabel(value: number): string {
  return PERIODS.find((period) => period.value === value)?.label ?? `${value} days`;
}

function TileView({ tile, data }: { tile: Tile; data: GlobalAnalytics | undefined }) {
  const { label, Icon, value } = tile;
  return (
    <div className="grid min-w-0 gap-4 rounded-3xl border border-border bg-card p-5 shadow-card">
      <span className="flex min-w-0 items-center gap-2 break-words text-sm font-medium text-muted-foreground">
        <Icon className="size-4 shrink-0" aria-hidden="true" />
        {label}
      </span>
      {data ? (
        <span className="text-4xl font-bold tabular-nums text-heading">{value(data.totals)}</span>
      ) : (
        <Skeleton className="h-10 w-20" />
      )}
      <span className="-mt-2 min-w-0 break-words text-xs text-muted-foreground">
        {tileCaption(tile, data)}
      </span>
    </div>
  );
}

/** How screenings are being used across Mantu, for a period. */
export default function AnalyticsPage() {
  const me = useMe();
  const [params, setParams] = useSearchParams();
  const rawParam = params.get('days');
  const raw = Number(rawParam);
  const days: Period = isPeriod(raw) ? raw : 30;
  // ?days=7 is not a window this page can request. Drop it so the address matches the 30 day request.
  useEffect(() => {
    if (rawParam === null || isPeriod(Number(rawParam))) return;
    const next = new URLSearchParams(params);
    next.delete('days');
    setParams(next, { replace: true });
  }, [params, rawParam, setParams]);
  const query = useGlobalAnalytics(days);
  const data = query.data;
  // keepPreviousData can show another window while the selected one is still in flight.
  // Say so. The figures and their timestamps stay the response already on screen.
  const shownDays = data?.days;
  const switching = query.isPlaceholderData && shownDays !== undefined && shownDays !== days;
  const [phase, setPhase] = useState<DataViewState>(initialDataView);
  const event = analyticsViewEvent(
    {
      hasData: data !== undefined,
      isError: query.isError,
      message: query.error instanceof Error ? query.error.message : 'Analytics could not be loaded',
      placeholder: query.isPlaceholderData,
    },
    phase,
  );
  const decided = applyTransition(phase, transitionDataView(phase, event), dataViewLog);
  if (
    decided.state.status !== phase.status ||
    (decided.state.status === 'error' &&
      phase.status === 'error' &&
      decided.state.message !== phase.message)
  ) {
    setPhase(decided.state);
  }
  const shown = decided.state;

  return (
    <>
      <PageHeader
        title="Analytics"
        description="How screenings are used across Mantu. Each number says what it counts. The dates under the title are the period, and when the figures were read."
        actions={
          <div
            role="group"
            aria-label="Period"
            aria-describedby={
              switching ? 'analytics-pending' : data ? 'analytics-range' : undefined
            }
            className="flex max-w-full flex-wrap items-center gap-1 rounded-full bg-muted p-1"
          >
            {PERIODS.map((p) => (
              <button
                key={p.value}
                type="button"
                aria-pressed={days === p.value}
                onClick={() => {
                  const next = new URLSearchParams(params);
                  if (p.value === 30) next.delete('days');
                  else next.set('days', String(p.value));
                  setParams(next, { replace: true });
                }}
                className={cn(
                  'inline-flex h-9 items-center rounded-full px-4 text-sm font-medium transition-colors focus-visible:outline-2 focus-visible:outline-ring',
                  days === p.value
                    ? 'bg-card text-heading shadow-sm'
                    : 'text-muted-foreground hover:text-foreground',
                )}
              >
                {p.label}
              </button>
            ))}
          </div>
        }
      />

      <p
        data-testid="analytics-note"
        className="-mt-4 mb-6 min-w-0 max-w-3xl break-words text-sm text-muted-foreground"
      >
        Opens count times a screening was opened. Plays count times a video was played. Watch time
        is the total time watched. New viewers count people who confirmed their email for the first
        time in the period. New forwards count people who confirmed a forwarded link for the first
        time in the period. Events are kept for 24 months by default (see Retention in Settings).
        When a viewer is erased, their viewing activity is removed, so these figures fall by what
        that person watched. Published videos and active screenings are a snapshot of the library at
        the time the figures were read.
      </p>

      {data ? (
        <p
          id="analytics-range"
          data-testid="analytics-range"
          aria-live="polite"
          className="-mt-2 mb-6 min-w-0 max-w-3xl break-words text-sm text-foreground"
        >
          From{' '}
          <time dateTime={new Date(data.since).toISOString()}>{formatUtcMinute(data.since)}</time>{' '}
          through{' '}
          <time dateTime={new Date(data.now).toISOString()}>{formatUtcMinute(data.now)}</time>. The
          start is included. This is {data.days} days of 24 hours, in UTC. Figures were read at{' '}
          <time dateTime={new Date(data.now).toISOString()}>{formatUtcMinute(data.now)}</time>.
        </p>
      ) : null}

      {switching && shownDays !== undefined ? (
        <p
          id="analytics-pending"
          role="status"
          data-testid="analytics-pending"
          className="-mt-4 mb-6 max-w-3xl text-sm text-foreground"
        >
          Loading {periodLabel(days)}. The figures below are still for {periodLabel(shownDays)}.
        </p>
      ) : null}

      {shown.status === 'error' ? (
        <div role="alert">
          <EmptyState
            icon={ChartColumn}
            title="Analytics could not be loaded"
            description={shown.message}
            action={<Button onClick={() => void query.refetch()}>Try again</Button>}
          />
        </div>
      ) : (
        <div
          aria-busy={query.isFetching || undefined}
          className={cn(
            'grid min-w-0 gap-8',
            query.isFetching && data && 'opacity-70 transition-opacity',
          )}
        >
          <section
            aria-label="Snapshot at request time"
            className="grid min-w-0 grid-cols-1 gap-4 sm:grid-cols-2"
          >
            {SNAPSHOTS.map((tile) => (
              <TileView key={tile.label} tile={tile} data={data} />
            ))}
          </section>
          <section
            aria-label="Rolling window"
            className="grid min-w-0 grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-3"
          >
            {WINDOW.map((tile) => (
              <TileView key={tile.label} tile={tile} data={data} />
            ))}
          </section>

          {data ? (
            <>
              <div className="grid min-w-0 gap-6 lg:grid-cols-2">
                <RankedList
                  title="Most played videos"
                  unit="plays"
                  unitOne="play"
                  empty="No video has been played in this window."
                  rows={data.topByPlays.map((v) => ({
                    key: v.videoId,
                    label: v.title,
                    value: v.plays,
                    detail: `${formatWatchTime(v.watchedMs)} watched`,
                    to: `/videos/${v.videoId}`,
                  }))}
                />
                <RankedList
                  title="Most shared videos"
                  unit="screenings"
                  unitOne="screening"
                  empty="No video has been shared in this window."
                  rows={data.topByShares.map((v) => ({
                    key: v.videoId,
                    label: v.title,
                    value: v.shares,
                    to: `/videos/${v.videoId}`,
                  }))}
                />
                <RankedList
                  title="Top sharers"
                  unit="screenings"
                  unitOne="screening"
                  empty="Nobody has created a screening in this window."
                  wrapLabel
                  rows={data.topSharers.map((s) => ({
                    key: s.userId,
                    label: s.name,
                    value: s.screenings,
                  }))}
                />

                <section
                  aria-label="Recent forwards"
                  className="grid min-w-0 content-start gap-4 rounded-3xl border border-border bg-card p-6 shadow-card"
                >
                  <h2 className="text-lg">Recent forwards</h2>
                  <p className="-mt-2 text-sm text-muted-foreground">
                    People who confirmed a forwarded link for the first time in this period. Only
                    their organisation is shown.
                  </p>
                  {data.recentForwards.length === 0 ? (
                    <p className="text-sm text-muted-foreground">
                      No one confirmed a forwarded link for the first time in this period.
                    </p>
                  ) : (
                    <ul className="min-w-0 divide-y divide-border">
                      {data.recentForwards.map((f) => (
                        <li
                          key={f.viewerId}
                          className="flex min-w-0 flex-wrap items-baseline justify-between gap-x-4 gap-y-1 py-3 first:pt-0 last:pb-0"
                        >
                          <span className="min-w-0 break-words text-sm">
                            <span className="font-medium text-heading">{f.domain}</span>{' '}
                            <span className="text-muted-foreground">opened</span>{' '}
                            <ScreeningLink
                              href={screeningsHref(me.data?.sections, `/screenings/${f.shareId}`)}
                              title={f.shareTitle ?? 'a screening'}
                            />
                          </span>
                          <When ms={f.at} className="text-sm text-muted-foreground" />
                        </li>
                      ))}
                    </ul>
                  )}
                </section>
              </div>
            </>
          ) : (
            <div role="status" className="grid gap-6 lg:grid-cols-2">
              <span className="sr-only">Loading analytics</span>
              {[0, 1, 2, 3].map((i) => (
                <Skeleton key={i} className="h-64 w-full rounded-3xl" />
              ))}
            </div>
          )}
        </div>
      )}
    </>
  );
}
