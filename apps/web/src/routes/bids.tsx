import { useQueryClient } from '@tanstack/react-query';
import { FACT_COMPANY_LABEL } from '@vision/core';
import { ClipboardList, Plus } from 'lucide-react';
import { useEffect } from 'react';
import { Link, useLocation } from 'react-router';
import { PageHeader } from '@/components/shell/PageHeader';
import { Button } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/empty-state';
import { Skeleton } from '@/components/ui/skeleton';
import { BidModel } from '@/components/bids/BidModel';
import { RfpDrop } from '@/components/bids/RfpDrop';
import { LandingStudio } from '@/components/landings/LandingStudio';
import { rebindDeletedBidCache, useBids } from '@/lib/bids';

/** Bid Pipeline. A person without `bid` does not reach this page. */
export default function BidsPage() {
  const location = useLocation();
  const queryClient = useQueryClient();
  const list = useBids();
  const focus = location.state as { deletedId?: string } | null;

  useEffect(() => {
    if (!focus?.deletedId) return;
    void queryClient.cancelQueries({ queryKey: ['bids', 'one', focus.deletedId] });
    queryClient.removeQueries({ queryKey: ['bids', 'one', focus.deletedId] });
    rebindDeletedBidCache(queryClient, focus.deletedId);
  }, [focus?.deletedId, queryClient]);

  const bids = list.data?.data ?? [];
  const pending = list.isPending;
  const failed = list.isError;
  const empty = !pending && !failed && bids.length === 0;
  const listed = !pending && !failed && bids.length > 0;

  return (
    <>
      <PageHeader
        title="Bid Pipeline"
        description="Drop an RFP. A finished bid becomes a landing page, a PowerPoint, and a Word proposal."
        actions={
          empty || pending ? null : (
            <Button asChild>
              <Link to="/bids/new">
                <Plus aria-hidden="true" />
                New bid
              </Link>
            </Button>
          )
        }
      />
      <div data-testid="bids-page" className="grid min-w-0 max-w-3xl gap-8">
        <RfpDrop />
        <BidModel />
        <LandingStudio />
        {pending ? (
          <div role="status" className="grid gap-4">
            <span className="sr-only">Loading</span>
            <Skeleton className="h-28 rounded-3xl" />
            <Skeleton className="h-28 rounded-3xl" />
          </div>
        ) : null}
        {failed ? (
          <div
            role="alert"
            className="rounded-3xl border border-danger/40 bg-danger-soft px-6 py-5 text-danger"
          >
            <p className="text-lg font-medium">Could not load bids</p>
            <p className="mt-2 max-w-xl text-sm leading-relaxed">
              Check the connection, then try again.
            </p>
            <Button className="mt-5" variant="secondary" onClick={() => void list.refetch()}>
              Try again
            </Button>
          </div>
        ) : null}
        {empty ? (
          <EmptyState
            icon={ClipboardList}
            title="No bids"
            description="Add the buyer's file, or paste their context."
            action={
              <Button asChild>
                <Link to="/bids/new">
                  <Plus aria-hidden="true" />
                  New bid
                </Link>
              </Button>
            }
          />
        ) : null}
        {listed ? (
          <ul className="grid min-w-0 gap-4">
            {bids.map((bid) => {
              const ratio =
                bid.coverage.total === 0 ? 0 : (bid.coverage.filled / bid.coverage.total) * 100;
              return (
                <li
                  key={bid.id}
                  className="relative rounded-3xl border border-border bg-card p-5 shadow-(--shadow-card) transition-[border-color] duration-150 hover:border-primary focus-within:outline-2 focus-within:outline-offset-2 focus-within:outline-ring"
                >
                  <div className="flex flex-wrap items-baseline justify-between gap-x-6 gap-y-1">
                    <div className="min-w-0">
                      <Link
                        to={`/bids/${bid.id}`}
                        className="break-words text-lg font-medium text-heading after:absolute after:inset-0 after:content-[''] focus-visible:outline-none"
                      >
                        {bid.title}
                      </Link>
                      <p className="mt-1 text-sm text-muted-foreground">
                        {FACT_COMPANY_LABEL[bid.company]}
                      </p>
                    </div>
                    <p className="shrink-0 text-sm tabular-nums text-muted-foreground">
                      <span className="text-base font-medium text-heading">
                        {bid.coverage.filled}
                      </span>
                      {` of ${bid.coverage.total} fields filled`}
                    </p>
                  </div>
                  <div
                    aria-hidden="true"
                    className="mt-4 h-1.5 overflow-hidden rounded-full bg-muted"
                  >
                    <div
                      className="h-full rounded-full bg-primary"
                      style={{ width: `${Math.round(ratio)}%` }}
                    />
                  </div>
                </li>
              );
            })}
          </ul>
        ) : null}
      </div>
    </>
  );
}
