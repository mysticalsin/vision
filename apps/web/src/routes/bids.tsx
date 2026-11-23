import { useQueryClient } from '@tanstack/react-query';
import { FACT_COMPANY_LABEL } from '@vision/core';
import { useEffect } from 'react';
import { Link, useLocation } from 'react-router';
import { PageHeader } from '@/components/shell/PageHeader';
import { Button } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/empty-state';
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
  const empty = !list.isPending && !list.isError && bids.length === 0;

  return (
    <>
      <PageHeader
        title="Bid Pipeline"
        actions={
          empty ? null : (
            <Button asChild>
              <Link to="/bids/new">New bid</Link>
            </Button>
          )
        }
      />
      <div data-testid="bids-page" className="grid min-w-0 max-w-3xl gap-8">
        {list.isPending ? <p>Loading</p> : null}
        {list.isError ? <p className="text-danger">Could not load</p> : null}
        {empty ? (
          <EmptyState
            title="No bids"
            action={
              <Button asChild>
                <Link to="/bids/new">New bid</Link>
              </Button>
            }
          />
        ) : null}
        {!list.isPending && !list.isError && bids.length > 0 ? (
          <ul className="grid min-w-0 gap-4">
            {bids.map((bid) => (
              <li key={bid.id} className="min-w-0">
                <Link to={`/bids/${bid.id}`} className="break-words text-lg text-heading">
                  {bid.title}
                </Link>
                <p className="text-sm">
                  {FACT_COMPANY_LABEL[bid.company]} · {bid.coverage.filled} of {bid.coverage.total}{' '}
                  fields filled
                </p>
              </li>
            ))}
          </ul>
        ) : null}
      </div>
    </>
  );
}
