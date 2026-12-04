import { ListChecks, TriangleAlert } from 'lucide-react';
import { Link } from 'react-router';
import { AdminPoster } from '@/components/admin/AdminPoster';
import { PageHeader } from '@/components/shell/PageHeader';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/empty-state';
import { Skeleton } from '@/components/ui/skeleton';
import { useReviewQueue } from '@/lib/admin';
import { formatDateTime } from '@/lib/format';

/** Versions waiting for a decision, oldest first. */
export default function ReviewQueuePage() {
  const queue = useReviewQueue();
  return (
    <>
      <PageHeader
        title="Review queue"
        description="Check what Vision detected before a video is published. The oldest wait at the top."
      />
      {queue.isPending ? (
        <div className="grid gap-3" role="status">
          <span className="sr-only">Loading the queue</span>
          {[0, 1, 2].map((i) => (
            <Skeleton key={i} className="h-28 w-full rounded-3xl" />
          ))}
        </div>
      ) : queue.isError ? (
        <EmptyState
          icon={TriangleAlert}
          title="The queue could not be loaded"
          description="Check your connection, then try again."
          action={<Button onClick={() => void queue.refetch()}>Try again</Button>}
        />
      ) : queue.items.length === 0 ? (
        <EmptyState
          icon={ListChecks}
          title="The queue is clear"
          description="Processed videos wait here for review before publishing."
          action={
            <Button asChild>
              <Link to="/admin/upload">Upload a video</Link>
            </Button>
          }
        />
      ) : (
        <ul className="grid w-full min-w-0 gap-3">
          {queue.items.map((item) => {
            const { pending, total } = item.detections;
            return (
              <li
                key={item.versionId}
                className="grid w-full min-w-0 max-w-full gap-4 rounded-3xl border border-border bg-card p-4 shadow-(--shadow-card) sm:grid-cols-[minmax(0,11rem)_minmax(0,1fr)_auto] sm:items-center"
              >
                <AdminPoster src={item.posterUrl} className="w-full min-w-0 max-w-full sm:w-44" />
                <div className="grid min-w-0 gap-2">
                  <div className="flex min-w-0 max-w-full flex-wrap items-center gap-2">
                    <h2 className="min-w-0 max-w-full text-lg [overflow-wrap:anywhere]">
                      {item.title}
                    </h2>
                    {item.isNewVersion ? (
                      <Badge tone="purple">New version {item.versionNumber}</Badge>
                    ) : null}
                  </div>
                  <div className="flex min-w-0 max-w-full flex-wrap items-center gap-3 text-sm text-muted-foreground">
                    <Badge tone={pending > 0 ? 'warning' : 'neutral'}>
                      {total === 0
                        ? 'No names detected'
                        : `${pending} of ${total} ${total === 1 ? 'name' : 'names'} to decide`}
                    </Badge>
                    <span className="min-w-0 max-w-full [overflow-wrap:anywhere]">
                      Uploaded {formatDateTime(item.uploadedAt)}
                      {item.uploadedBy ? ` by ${item.uploadedBy}` : ''}
                    </span>
                  </div>
                </div>
                <Button asChild>
                  <Link
                    to={`/admin/review/${item.videoId}?versionId=${item.versionId}`}
                    aria-label={`Review: ${item.title}`}
                  >
                    Review
                  </Link>
                </Button>
              </li>
            );
          })}
        </ul>
      )}
      {queue.hasNextPage ? (
        <div className="mt-6 flex justify-center">
          <Button
            variant="secondary"
            loading={queue.isFetchingNextPage}
            onClick={() => void queue.fetchNextPage()}
          >
            Load more
          </Button>
        </div>
      ) : null}
    </>
  );
}
