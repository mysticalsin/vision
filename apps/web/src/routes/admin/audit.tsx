import { ChevronRight, ScrollText } from 'lucide-react';
import { Link, useSearchParams } from 'react-router';
import { screeningsHref } from '@/components/shell/nav';
import { PageHeader } from '@/components/shell/PageHeader';
import { Button } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/empty-state';
import { Input, Label } from '@/components/ui/input';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { Skeleton } from '@/components/ui/skeleton';
import { actionLabel, AUDIT_GROUPS } from '@/lib/admin';
import { useMe } from '@/lib/auth';
import { auditTarget } from '@/lib/audit-links';
import { cn } from '@/lib/cn';
import { formatDateTime } from '@/lib/format';
import { useAudit, useStaff, type AuditFilter, type AuditRow } from '@/lib/portal';
import { onScrollRegionKeyDown } from '@/lib/scroll-region';

const ALL = 'all';
const th = 'px-4 py-3 text-left text-xs font-medium uppercase tracking-wide text-muted-foreground';

function Entry({ row }: { row: AuditRow }) {
  const me = useMe();
  const target = auditTarget(row.targetType, row.targetId, row.metadata);
  const to = target ? screeningsHref(me.data?.sections, target.to) : null;
  const hasDetails = row.metadata !== null && Object.keys(row.metadata).length > 0;
  return (
    <tr className="border-b border-border align-top last:border-0">
      <td className="whitespace-nowrap px-4 py-4 tabular-nums text-muted-foreground">
        <time dateTime={new Date(row.createdAt).toISOString()}>
          {formatDateTime(row.createdAt)}
        </time>
      </td>
      <td className="px-4 py-4 font-medium text-heading">
        {row.actorName ?? (row.actorType === 'viewer' ? 'A viewer' : 'Vision')}
      </td>
      <td className="px-4 py-4">
        <span className="text-foreground">{actionLabel(row.action)}</span>
        <p className="mt-0.5 font-mono text-xs text-muted-foreground">{row.action}</p>
      </td>
      <td className="px-4 py-4">
        {to ? (
          <Link to={to} className="text-link hover:underline">
            {target?.label}
          </Link>
        ) : (
          <span className="text-muted-foreground">{target?.label ?? '–'}</span>
        )}
      </td>
      <td className="px-4 py-4">
        {hasDetails ? (
          <details className="group">
            <summary className="inline-flex cursor-pointer list-none items-center gap-1 text-sm text-link focus-visible:outline-2 focus-visible:outline-ring [&::-webkit-details-marker]:hidden">
              <ChevronRight
                className="size-4 transition-transform group-open:rotate-90 motion-reduce:transition-none"
                aria-hidden="true"
              />
              Details
              <span className="sr-only"> of {actionLabel(row.action)}</span>
            </summary>
            {/* React escapes the text: a value that looks like markup is shown as written. */}
            <pre className="mt-2 max-w-md overflow-x-auto whitespace-pre-wrap break-words rounded-xl bg-muted p-3 font-mono text-xs text-foreground">
              {JSON.stringify(row.metadata, null, 2)}
            </pre>
          </details>
        ) : (
          <span className="text-muted-foreground">–</span>
        )}
      </td>
    </tr>
  );
}

/** The audit log, newest first, filtered by action group, person and dates. */
export default function AuditPage() {
  const [params, setParams] = useSearchParams();
  const filter: AuditFilter = {
    prefix: params.get('group') ?? '',
    actorId: params.get('actor') ?? '',
    from: params.get('from') ?? '',
    to: params.get('to') ?? '',
  };
  const staff = useStaff();
  const log = useAudit(filter);
  const filtered = Object.values(filter).some(Boolean);

  const set = (key: 'group' | 'actor' | 'from' | 'to', value: string) => {
    const next = new URLSearchParams(params);
    if (value) next.set(key, value);
    else next.delete(key);
    setParams(next, { replace: true });
  };

  return (
    <>
      <PageHeader
        title="Audit log"
        description="Who did what, and when. Entries are kept for the retention period set in Settings."
      />

      <form
        aria-label="Filter the audit log"
        onSubmit={(e) => e.preventDefault()}
        className="mb-6 grid gap-4 sm:grid-cols-2 xl:grid-cols-[repeat(4,minmax(0,1fr))_auto] xl:items-end"
      >
        <div>
          <Label htmlFor="audit-group">Action</Label>
          <Select
            value={filter.prefix || ALL}
            onValueChange={(v) => set('group', v === ALL ? '' : v)}
          >
            <SelectTrigger id="audit-group">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={ALL}>All actions</SelectItem>
              {AUDIT_GROUPS.map((g) => (
                <SelectItem key={g.prefix} value={g.prefix}>
                  {g.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <div>
          <Label htmlFor="audit-actor">Person</Label>
          <Select
            value={filter.actorId || ALL}
            onValueChange={(v) => set('actor', v === ALL ? '' : v)}
          >
            <SelectTrigger id="audit-actor">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={ALL}>Anyone</SelectItem>
              {staff.items.map((u) => (
                <SelectItem key={u.id} value={u.id}>
                  {u.name || u.email}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <div>
          <Label htmlFor="audit-from">From</Label>
          <Input
            id="audit-from"
            type="date"
            value={filter.from}
            max={filter.to || undefined}
            onChange={(e) => set('from', e.target.value)}
          />
        </div>
        <div>
          <Label htmlFor="audit-to">To</Label>
          <Input
            id="audit-to"
            type="date"
            value={filter.to}
            min={filter.from || undefined}
            onChange={(e) => set('to', e.target.value)}
          />
        </div>
        <Button
          variant="ghost"
          className="h-12"
          disabled={!filtered}
          onClick={() => setParams(new URLSearchParams(), { replace: true })}
        >
          Clear filters
        </Button>
      </form>

      {log.isPending ? (
        <div role="status" className="grid gap-3">
          <span className="sr-only">Loading the audit log</span>
          {[0, 1, 2, 3, 4].map((i) => (
            <Skeleton key={i} className="h-14 w-full rounded-2xl" />
          ))}
        </div>
      ) : log.isError ? (
        <EmptyState
          icon={ScrollText}
          title="The audit log could not be loaded"
          description={log.error.message}
          action={<Button onClick={() => void log.refetch()}>Try again</Button>}
        />
      ) : log.items.length === 0 ? (
        <EmptyState
          icon={ScrollText}
          title={filtered ? 'No entries match these filters' : 'No entries yet'}
          description={
            filtered
              ? 'Widen the dates or choose another action or person.'
              : 'Sensitive actions are recorded here as they happen.'
          }
          {...(filtered
            ? {
                action: (
                  <Button onClick={() => setParams(new URLSearchParams(), { replace: true })}>
                    Clear filters
                  </Button>
                ),
              }
            : {})}
        />
      ) : (
        <div
          className={cn(
            log.isFetching && !log.isFetchingNextPage && 'opacity-70 transition-opacity',
          )}
        >
          <div
            role="region"
            aria-label="Audit entries"
            tabIndex={0}
            onKeyDown={onScrollRegionKeyDown}
            className="relative min-w-0 max-w-full overflow-x-auto rounded-3xl border border-border bg-card shadow-card"
          >
            <table className="w-full min-w-[56rem] border-collapse text-sm">
              <caption className="sr-only">Audit log, newest first</caption>
              <thead>
                <tr className="border-b border-border bg-muted/40">
                  <th scope="col" className={th}>
                    Time
                  </th>
                  <th scope="col" className={th}>
                    Who
                  </th>
                  <th scope="col" className={th}>
                    Action
                  </th>
                  <th scope="col" className={th}>
                    Target
                  </th>
                  <th scope="col" className={th}>
                    Details
                  </th>
                </tr>
              </thead>
              <tbody>
                {log.items.map((row) => (
                  <Entry key={row.id} row={row} />
                ))}
              </tbody>
            </table>
          </div>
          {log.hasNextPage ? (
            <div className="mt-6 flex justify-center">
              <Button
                variant="secondary"
                loading={log.isFetchingNextPage}
                onClick={() => void log.fetchNextPage()}
              >
                Load more
              </Button>
            </div>
          ) : null}
        </div>
      )}
    </>
  );
}
