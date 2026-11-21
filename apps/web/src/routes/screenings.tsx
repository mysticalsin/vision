import { MonitorPlay, Plus } from 'lucide-react';
import { Link, useSearchParams } from 'react-router';
import {
  isStatus,
  ListSkeleton,
  ShareTable,
  STATUS_EMPTY,
  STATUS_TABS,
} from '@/components/share/ShareTable';
import { canOpenScreenings } from '@/components/shell/nav';
import { PageHeader } from '@/components/shell/PageHeader';
import { Button } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/empty-state';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { useMe } from '@/lib/auth';
import { cn } from '@/lib/cn';
import { useShareList, type ListStatus, type ShareScope } from '@/lib/shares';

export default function ScreeningsPage() {
  const me = useMe().data;
  const isAdmin = me?.sections?.includes('platform.admin') ?? false;
  const [params, setParams] = useSearchParams();
  const statusParam = params.get('status');
  const status: ListStatus = isStatus(statusParam) ? statusParam : 'active';
  const scope: ShareScope = isAdmin && params.get('scope') === 'all' ? 'all' : 'mine';
  const list = useShareList(scope, status);

  const update = (next: { status?: ListStatus; scope?: ShareScope }) => {
    const search = new URLSearchParams(params);
    const s = next.status ?? status;
    const sc = next.scope ?? scope;
    if (s === 'active') search.delete('status');
    else search.set('status', s);
    if (sc === 'mine') search.delete('scope');
    else search.set('scope', sc);
    setParams(search, { replace: true });
  };

  return (
    <>
      <PageHeader
        title={scope === 'all' ? 'All screenings' : 'My screenings'}
        description={
          scope === 'all'
            ? 'Every screening created at Mantu, with who has watched.'
            : 'The links you have shared, and who has watched them.'
        }
        actions={
          canOpenScreenings(me?.sections) ? (
            <Button asChild>
              <Link to="/screenings/new">
                <Plus aria-hidden="true" />
                New screening
              </Link>
            </Button>
          ) : null
        }
      />

      <Tabs value={status} onValueChange={(v) => isStatus(v) && update({ status: v })}>
        <div className="mb-6 flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
          <TabsList aria-label="Filter by status">
            {STATUS_TABS.map((t) => (
              <TabsTrigger key={t.value} value={t.value}>
                {t.label}
              </TabsTrigger>
            ))}
          </TabsList>

          {isAdmin ? (
            <div
              role="group"
              aria-label="Whose screenings"
              className="inline-flex items-center gap-1 rounded-full bg-muted p-1"
            >
              {(
                [
                  ['mine', 'Mine'],
                  ['all', 'Everyone'],
                ] as const
              ).map(([value, label]) => (
                <button
                  key={value}
                  type="button"
                  aria-pressed={scope === value}
                  onClick={() => update({ scope: value })}
                  className={cn(
                    'inline-flex h-9 items-center rounded-full px-4 text-sm font-medium transition-colors focus-visible:outline-2 focus-visible:outline-ring',
                    scope === value
                      ? 'bg-card text-heading shadow-sm'
                      : 'text-muted-foreground hover:text-foreground',
                  )}
                >
                  {label}
                </button>
              ))}
            </div>
          ) : null}
        </div>

        <TabsContent
          value={status}
          className={cn(
            'mt-0',
            list.isFetching && !list.isPending && 'opacity-70 transition-opacity',
          )}
        >
          {list.isPending ? (
            <ListSkeleton />
          ) : list.isError ? (
            <EmptyState
              icon={MonitorPlay}
              title="Could not load screenings"
              description={list.error.message}
              action={<Button onClick={() => void list.refetch()}>Try again</Button>}
            />
          ) : list.items.length === 0 ? (
            <EmptyState
              icon={MonitorPlay}
              title={STATUS_EMPTY[status].title}
              description={STATUS_EMPTY[status].description}
              action={
                <Button asChild>
                  <Link to="/">Browse the library</Link>
                </Button>
              }
            />
          ) : (
            <>
              <ShareTable items={list.items} showOwner={scope === 'all'} />
              {list.hasNextPage ? (
                <div className="mt-6 flex justify-center">
                  <Button
                    variant="secondary"
                    loading={list.isFetchingNextPage}
                    onClick={() => void list.fetchNextPage()}
                  >
                    Load more
                  </Button>
                </div>
              ) : null}
            </>
          )}
        </TabsContent>
      </Tabs>
    </>
  );
}
