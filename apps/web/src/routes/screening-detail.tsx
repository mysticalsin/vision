import { useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, Flag, MonitorPlay } from 'lucide-react';
import { useRef, type ReactNode } from 'react';
import { Link, useParams } from 'react-router';
import { CopyShareLink } from '@/components/share/CopyLink';
import { ProblemStaff } from '@/components/share/ProblemStaff';
import { QuestionQueue } from '@/components/share/QuestionQueue';
import { AccessModeButton, ExtendMenu, RevokeButton } from '@/components/share/ShareActions';
import { ShareStats } from '@/components/share/ShareStats';
import { RoomMetric } from '@/components/share/RoomMetric';
import { FlaggedBadge, StatusBadge } from '@/components/share/StatusBadge';
import { Timeline } from '@/components/share/Timeline';
import { VideoCompletion } from '@/components/share/VideoCompletion';
import { ViewerTable } from '@/components/share/ViewerTable';
import { When } from '@/components/share/When';
import { screeningsHref } from '@/components/shell/nav';
import { Button } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/empty-state';
import { Skeleton } from '@/components/ui/skeleton';
import { api, ApiError } from '@/lib/api';
import { useMe } from '@/lib/auth';
import { formatDate } from '@/lib/format';
import { SHARES_KEY, useShare, type ShareDetail } from '@/lib/shares';

function DetailSkeleton() {
  return (
    <div role="status" className="grid gap-6">
      <span className="sr-only">Loading screening</span>
      <Skeleton className="h-10 w-2/3" />
      <Skeleton className="h-5 w-1/3" />
      <Skeleton className="h-32 w-full rounded-3xl" />
      <Skeleton className="h-64 w-full rounded-3xl" />
    </div>
  );
}

function Panel({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="grid grid-cols-1 gap-4">
      <h2 className="text-xl font-medium text-heading">{title}</h2>
      {children}
    </section>
  );
}

function ExpiryLine({ share }: { share: ShareDetail['share'] }) {
  if (share.revokedAt !== null) {
    return (
      <>
        Revoked <When ms={share.revokedAt} />
      </>
    );
  }
  if (share.expiresAt === null) return <>Never expires</>;
  return share.status === 'expired' ? (
    <>
      Expired <When ms={share.expiresAt} />
    </>
  ) : (
    <>
      Expires <When ms={share.expiresAt} />
    </>
  );
}

function errorText(error: unknown): string {
  return error instanceof Error && error.message
    ? error.message
    : 'Something went wrong. Try again.';
}

/** A refresh failed after the screening was already on screen. Keep that screening; offer another try. */
function RefreshError({
  message,
  busy,
  onRetry,
}: {
  message: string;
  busy: boolean;
  onRetry: () => void;
}) {
  return (
    <div
      role="alert"
      className="mb-6 flex flex-wrap items-center justify-between gap-3 rounded-2xl bg-danger-soft px-5 py-4 text-danger"
    >
      <p className="text-sm">
        <span className="font-medium">Could not refresh this screening. </span>
        {message}
      </p>
      <Button onClick={onRetry} loading={busy}>
        Try again
      </Button>
    </div>
  );
}

function DetailView({ data }: { data: ShareDetail }) {
  const listHref = screeningsHref(useMe().data?.sections, '/screenings');
  const { share, items, viewers, totals, timeline } = data;
  const heading = useRef<HTMLHeadingElement>(null);
  const queryClient = useQueryClient();
  const live = share.status !== 'revoked';
  // The count leaves out people who declined tracking. The list does not, so a lone decliner is not "nobody".
  const unseen = viewers.length === 0 && timeline.length === 0;
  const flagged = share.flaggedAt !== null;
  const announcedAt = share.revokedAt ?? share.expiresAt;

  return (
    <>
      {listHref ? (
        <Link
          to={listHref}
          className="mb-5 inline-flex items-center gap-2 text-sm font-medium text-link no-underline hover:underline"
        >
          <ArrowLeft className="size-4" aria-hidden="true" />
          My screenings
        </Link>
      ) : null}

      <header className="mb-8 flex flex-col gap-5 lg:flex-row lg:items-start lg:justify-between">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-3">
            <h1
              ref={heading}
              tabIndex={-1}
              className="min-w-0 break-words text-3xl leading-tight outline-none sm:text-4xl"
            >
              {share.title}
            </h1>
          </div>
          <div className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-2">
            <StatusBadge status={share.status} data-testid="share-status" />
            {flagged ? <FlaggedBadge /> : null}
            <p className="text-sm text-muted-foreground">
              <ExpiryLine share={share} />
              {announcedAt !== null ? (
                <span className="sr-only"> on {formatDate(announcedAt)}</span>
              ) : null}
              {' · '}Created <When ms={share.createdAt} /> by{' '}
              {share.createdBy.name ?? 'a colleague'}
              {' · '}Watermark {share.watermark ? 'on' : 'off'}
              {share.accessMode === 'public'
                ? ' · Fully public. No email.'
                : share.domainLock && share.domainLock.length > 0
                  ? ` · Email required · Limited to ${share.domainLock.join(', ')} and invited people`
                  : ' · Email required'}
            </p>
          </div>
          {share.expiresAt === null && live ? (
            <p className="mt-2 text-sm text-warning-text">
              Lifetime link: it stays valid until you revoke it.
            </p>
          ) : null}
        </div>

        {live ? (
          <div className="flex shrink-0 flex-wrap items-center gap-3">
            <CopyShareLink shareId={share.id} />
            <AccessModeButton
              shareId={share.id}
              accessMode={share.accessMode}
              domainLock={share.domainLock}
            />
            <ExtendMenu shareId={share.id} expiresAt={share.expiresAt} />
            <RevokeButton shareId={share.id} onRevoked={() => heading.current?.focus()} />
          </div>
        ) : null}
      </header>

      {flagged ? (
        <section
          aria-label="Flagged screening"
          className="mb-8 flex items-start gap-3 rounded-2xl bg-warning-soft px-5 py-4 text-warning-text"
        >
          <Flag className="mt-0.5 size-5 shrink-0" aria-hidden="true" />
          <div>
            <p className="font-medium">A video in this screening now names a customer</p>
            <p className="mt-1 text-sm">
              It was moved from Anonymised to Customers after this screening was created. Check that
              the people who have the link should see it, and revoke the screening if not.
            </p>
          </div>
        </section>
      ) : null}

      <div className="grid grid-cols-1 gap-10">
        {live ? (
          <ProblemStaff
            videos={items.map((item) => ({ videoId: item.videoId, title: item.title }))}
            briefs={data.briefs ?? []}
            onApprove={(input) => {
              void api(`/api/shares/${share.id}/problem-template`, {
                method: 'POST',
                body: input,
              }).then(() => queryClient.invalidateQueries({ queryKey: SHARES_KEY }));
            }}
            onBind={(videoId) => {
              void api(`/api/shares/${share.id}/problem-proof`, {
                method: 'POST',
                body: { videoId },
              }).then(() => queryClient.invalidateQueries({ queryKey: SHARES_KEY }));
            }}
            onRelease={(viewerId) => {
              void api(`/api/shares/${share.id}/briefs/${viewerId}/release`, {
                method: 'POST',
                body: {},
              }).then(() => queryClient.invalidateQueries({ queryKey: SHARES_KEY }));
            }}
          />
        ) : null}
        <ShareStats totals={totals} completion={totals.averageCompletion} />
        {data.problemMetric ? <RoomMetric metric={data.problemMetric} /> : null}

        {share.message ? (
          <Panel title="Message">
            <blockquote className="max-w-3xl whitespace-pre-line rounded-2xl border-l-4 border-primary bg-card px-5 py-4 text-foreground shadow-card">
              {share.message}
            </blockquote>
          </Panel>
        ) : null}

        <Panel title="Videos">
          <div className="rounded-3xl border border-border bg-card p-5 shadow-card sm:p-6">
            <VideoCompletion
              items={items}
              completion={data.videoCompletion}
              audience={totals.viewers}
            />
          </div>
        </Panel>

        <Panel title="Questions">
          <QuestionQueue shareId={share.id} />
        </Panel>

        {unseen ? (
          <EmptyState
            icon={MonitorPlay}
            title="No views yet"
            description="Viewers and their activity appear here as soon as someone verifies their email and opens the link."
          />
        ) : (
          <>
            <Panel title="Viewers">
              <ViewerTable viewers={viewers} items={items} truncated={data.viewersTruncated} />
            </Panel>
            <Panel title="Activity">
              <div className="rounded-3xl border border-border bg-card p-3 shadow-card sm:p-4">
                <Timeline events={timeline} items={items} />
              </div>
            </Panel>
          </>
        )}
      </div>
    </>
  );
}

export default function ScreeningDetailPage() {
  const { id = '' } = useParams();
  const query = useShare(id);
  const listHref = screeningsHref(useMe().data?.sections, '/screenings');

  // A failed refresh keeps the screening already loaded. Replacing it would hide figures the user has.
  if (query.data === undefined) {
    if (query.isError) {
      const missing = query.error instanceof ApiError && query.error.status === 404;
      const failure = (
        <EmptyState
          icon={MonitorPlay}
          level={missing ? 1 : 2}
          title={missing ? 'Screening not found' : 'Could not load this screening'}
          description={
            missing
              ? 'It may have been deleted, or it belongs to someone else.'
              : errorText(query.error)
          }
          action={
            missing && listHref ? (
              <Button asChild>
                <Link to={listHref}>Back to my screenings</Link>
              </Button>
            ) : missing ? undefined : (
              <Button onClick={() => void query.refetch()}>Try again</Button>
            )
          }
        />
      );
      return missing ? failure : <div role="alert">{failure}</div>;
    }
    return <DetailSkeleton />;
  }

  return (
    <div aria-busy={query.isFetching || undefined}>
      {query.isError ? (
        <RefreshError
          message={errorText(query.error)}
          busy={query.isFetching}
          onRetry={() => void query.refetch()}
        />
      ) : null}
      <DetailView data={query.data} />
    </div>
  );
}
