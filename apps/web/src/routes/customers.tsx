import { keepPreviousData, useInfiniteQuery } from '@tanstack/react-query';
import { Building2, Search, TriangleAlert } from 'lucide-react';
import { useEffect, useId, useRef, useState } from 'react';
import { CustomerTile } from '@/components/library/CustomerTile';
import { PageHeader } from '@/components/shell/PageHeader';
import { Button } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/empty-state';
import { Skeleton } from '@/components/ui/skeleton';
import { api, ApiError } from '@/lib/api';
import { formatNumber } from '@/lib/format';
import type { CustomerSummary } from '@/lib/library';

const GRID = 'grid gap-4 sm:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-4';

/** One screen of tiles. The server rejects anything above its hard maximum. */
const PAGE = 50;

interface CustomerDirectoryPage {
  items: CustomerSummary[];
  nextCursor: string | null;
  total: number;
}

function directoryPath(q: string, cursor: string | null) {
  const search = new URLSearchParams({ limit: String(PAGE) });
  if (q) search.set('q', q);
  if (cursor) search.set('cursor', cursor);
  return `/api/library/customers?${search.toString()}`;
}

function countLabel(loaded: number, total: number) {
  if (loaded === total) return `${formatNumber(total)} ${total === 1 ? 'customer' : 'customers'}`;
  return `${formatNumber(loaded)} of ${formatNumber(total)} customers`;
}

/** A page of customers, then the next page. `q` is applied on the server, across the whole directory. */
function useCustomerDirectory(q: string) {
  const query = useInfiniteQuery({
    queryKey: ['library', 'customers', 'directory', q],
    initialPageParam: null as string | null,
    queryFn: ({ pageParam, signal }) =>
      api<CustomerDirectoryPage>(directoryPath(q, pageParam), { signal }),
    getNextPageParam: (last) => last.nextCursor,
    placeholderData: keepPreviousData,
    retry: false,
  });
  const items = query.data?.pages.flatMap((page) => page.items) ?? [];
  const total = query.data?.pages.at(-1)?.total ?? 0;
  return { query, items, total };
}

/** Every customer with a published video: one page of tiles, then Load more. Search covers the whole directory. */
export default function CustomersPage() {
  const [find, setFind] = useState('');
  const [q, setQ] = useState('');
  const [many, setMany] = useState(false);
  const inputId = useId();
  const listId = useId();
  const countId = useId();
  const moreRef = useRef<HTMLButtonElement>(null);
  const rows = useRef(new Map<string, HTMLLIElement>());
  const pendingNewIndex = useRef<number | null>(null);
  const { query, items, total } = useCustomerDirectory(q);
  const typed = find.trim();
  const settling = typed !== q;

  useEffect(() => {
    const timer = window.setTimeout(() => setQ(typed), 200);
    return () => window.clearTimeout(timer);
  }, [typed]);

  if (!many && q === '' && total > 8) setMany(true);

  const nextFailed = query.isFetchNextPageError;
  useEffect(() => {
    if (pendingNewIndex.current === null) return;
    if (query.isFetchingNextPage) {
      moreRef.current?.focus();
      return;
    }
    const index = pendingNewIndex.current;
    pendingNewIndex.current = null;
    if (nextFailed) {
      moreRef.current?.focus();
      return;
    }
    if (query.hasNextPage) {
      moreRef.current?.focus();
      return;
    }
    const id = items[index]?.id;
    const link = id ? rows.current.get(id)?.querySelector('a') : null;
    if (link instanceof HTMLElement) link.focus();
    else document.getElementById(countId)?.focus();
  }, [query.isFetchingNextPage, query.hasNextPage, nextFailed, items, countId]);

  const showSearch = many || typed !== '';
  const showSkeleton = query.isPending && items.length === 0;
  const showError = query.isError && items.length === 0 && !settling;
  const showEmpty = !showSkeleton && !showError && !settling && typed === '' && total === 0;
  const showMiss =
    !showSkeleton && !showError && !settling && !query.isFetching && typed !== '' && total === 0;

  return (
    <>
      <PageHeader title="Customers" description="Videos grouped by the customer they feature." />
      {showSkeleton ? (
        <div role="status" className={GRID}>
          <span className="sr-only">Loading customers</span>
          {Array.from({ length: 8 }, (_, i) => (
            <Skeleton key={i} className="h-24 rounded-3xl" />
          ))}
        </div>
      ) : showError ? (
        <EmptyState
          icon={TriangleAlert}
          title={
            query.error instanceof ApiError && query.error.status === 403
              ? 'You do not have access to customers'
              : 'Customers could not be loaded'
          }
          description={
            query.error instanceof ApiError && query.error.status === 403
              ? 'Customers are part of the videos section. This account does not include it.'
              : 'Check your connection, then try again.'
          }
          action={
            query.error instanceof ApiError && query.error.status === 403 ? undefined : (
              <Button onClick={() => void query.refetch()}>Try again</Button>
            )
          }
        />
      ) : showEmpty ? (
        <EmptyState
          icon={Building2}
          title="No customers yet"
          description="Customers appear once a published video names them."
        />
      ) : (
        <>
          {showSearch ? (
            <div className="relative mb-6 max-w-md">
              <label htmlFor={inputId} className="sr-only">
                Find a customer
              </label>
              <Search
                className="pointer-events-none absolute top-1/2 left-4 size-4 -translate-y-1/2 text-muted-foreground"
                aria-hidden="true"
              />
              <input
                id={inputId}
                type="search"
                value={find}
                onChange={(e) => setFind(e.target.value)}
                placeholder="Find a customer"
                autoComplete="off"
                aria-controls={listId}
                className="h-11 w-full rounded-full border border-input bg-card pr-4 pl-11 text-sm text-foreground placeholder:text-muted-foreground"
              />
            </div>
          ) : null}
          {showMiss ? (
            <p role="status" className="py-10 text-center text-muted-foreground">
              No customer matches “{typed}”.
            </p>
          ) : (
            <>
              <p
                id={countId}
                role="status"
                tabIndex={-1}
                aria-label={countLabel(items.length, total)}
                className="mb-4 text-sm font-medium text-muted-foreground tabular-nums"
              >
                {countLabel(items.length, total)}
              </p>
              <ul
                id={listId}
                aria-label="Customers"
                aria-busy={query.isFetching || undefined}
                className={GRID}
              >
                {items.map((customer) => (
                  <li
                    key={customer.id}
                    ref={(node) => {
                      if (node) rows.current.set(customer.id, node);
                      else rows.current.delete(customer.id);
                    }}
                    className="min-w-0"
                  >
                    <CustomerTile customer={customer} />
                  </li>
                ))}
              </ul>
              {nextFailed ? (
                <p role="alert" className="mt-6 text-center text-sm text-danger">
                  More customers could not be loaded. Try again.
                </p>
              ) : null}
              {query.hasNextPage ? (
                <div className="mt-10 flex justify-center">
                  <Button
                    ref={moreRef}
                    variant="secondary"
                    size="lg"
                    aria-busy={query.isFetchingNextPage || undefined}
                    aria-describedby={countId}
                    aria-label="Load more customers"
                    onClick={() => {
                      if (query.isFetchingNextPage) return;
                      pendingNewIndex.current = items.length;
                      void query.fetchNextPage();
                    }}
                  >
                    Load more
                  </Button>
                </div>
              ) : null}
            </>
          )}
        </>
      )}
    </>
  );
}
