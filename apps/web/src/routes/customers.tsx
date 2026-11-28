import { Building2, Search, TriangleAlert } from 'lucide-react';
import { useId, useState } from 'react';
import { CustomerTile } from '@/components/library/CustomerTile';
import { PageHeader } from '@/components/shell/PageHeader';
import { Button } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/empty-state';
import { Skeleton } from '@/components/ui/skeleton';
import { useCustomers } from '@/lib/library';
import { includesText } from '@/lib/text';

const GRID = 'grid gap-4 sm:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-4';

/** Every customer with a published video: a tile each, with how many videos. */
export default function CustomersPage() {
  const customers = useCustomers();
  const [find, setFind] = useState('');
  const inputId = useId();
  const shown = (customers.data ?? []).filter((c) => includesText(c.name, find));
  const total = customers.data?.length ?? 0;

  return (
    <>
      <PageHeader title="Customers" />
      {customers.isPending ? (
        <div role="status" className={GRID}>
          <span className="sr-only">Loading customers</span>
          {Array.from({ length: 8 }, (_, i) => (
            <Skeleton key={i} className="h-24 rounded-3xl" />
          ))}
        </div>
      ) : customers.isError ? (
        <EmptyState
          icon={TriangleAlert}
          title="Customers could not be loaded"
          description="Check your connection, then try again."
          action={<Button onClick={() => void customers.refetch()}>Try again</Button>}
        />
      ) : total === 0 ? (
        <EmptyState
          icon={Building2}
          title="No customers yet"
          description="Customers appear once a published video names them."
        />
      ) : (
        <>
          {total > 8 ? (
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
                className="h-11 w-full rounded-full border border-input bg-card pr-4 pl-11 text-sm text-foreground placeholder:text-muted-foreground"
              />
            </div>
          ) : null}
          {shown.length === 0 ? (
            <p role="status" className="py-10 text-center text-muted-foreground">
              No customer matches “{find.trim()}”.
            </p>
          ) : (
            <ul className={GRID}>
              {shown.map((customer) => (
                <li key={customer.id} className="min-w-0">
                  <CustomerTile customer={customer} />
                </li>
              ))}
            </ul>
          )}
        </>
      )}
    </>
  );
}
