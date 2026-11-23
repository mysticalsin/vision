import { formatNumber, formatPercent, formatWatchTime } from '@/lib/format';
import { cn } from '@/lib/cn';
import { Badge } from '@/components/ui/badge';
import { domainOf, isErasedViewer, type ShareItem, type ShareViewer } from '@/lib/shares';
import { When } from './When';

const th = 'px-4 py-3 text-left text-xs font-medium uppercase tracking-wide text-muted-foreground';
const num = 'px-4 py-4 text-right tabular-nums';

function declinedTracking(viewer: ShareViewer): boolean {
  return (
    viewer.opens === null &&
    viewer.plays === null &&
    viewer.watchedMs === null &&
    viewer.completionByVideo === null
  );
}

/** One small bar per video: how far this viewer got. */
function MiniBars({ items, viewer }: { items: readonly ShareItem[]; viewer: ShareViewer }) {
  return (
    <div className="flex items-center gap-1.5">
      {items.map((item) => {
        const value = viewer.completionByVideo?.[item.videoId];
        return (
          <div
            key={item.videoId}
            role="img"
            aria-label={
              value === undefined
                ? `${item.title}: not started`
                : `${item.title}: ${formatPercent(value)}`
            }
            title={value === undefined ? 'Not started' : formatPercent(value)}
            className={cn(
              'h-2 w-10 overflow-hidden rounded-full bg-muted',
              item.status !== 'available' && 'opacity-40',
            )}
          >
            <div
              className="h-full rounded-full bg-primary"
              style={{ width: `${Math.round((value ?? 0) * 100)}%` }}
            />
          </div>
        );
      })}
    </div>
  );
}

/** Everyone who verified their email for the screening, most recently seen first. */
export function ViewerTable({
  viewers,
  items,
  truncated,
}: {
  viewers: readonly ShareViewer[];
  items: readonly ShareItem[];
  /** The API caps the list: totals still cover everyone. */
  truncated: boolean;
}) {
  return (
    <div>
      <div
        role="region"
        aria-label="Viewer list"
        tabIndex={0}
        className="overflow-x-auto rounded-3xl border border-border bg-card shadow-card"
      >
        <table aria-label="Viewers" className="w-full min-w-[56rem] border-collapse text-sm">
          <thead>
            <tr className="border-b border-border bg-muted/40">
              <th scope="col" className={th}>
                Viewer
              </th>
              <th scope="col" className={cn(th, 'text-right')}>
                Opens
              </th>
              <th scope="col" className={cn(th, 'text-right')}>
                Plays
              </th>
              <th scope="col" className={cn(th, 'text-right')}>
                Watch time
              </th>
              <th scope="col" className={th}>
                Completion
              </th>
              <th scope="col" className={th}>
                First seen
              </th>
              <th scope="col" className={th}>
                Last seen
              </th>
            </tr>
          </thead>
          <tbody>
            {viewers.map((v) => {
              const declined = declinedTracking(v);
              return (
                <tr key={v.email} className="border-b border-border last:border-0">
                  <th scope="row" className="px-4 py-4 text-left font-normal">
                    {isErasedViewer(v.email) ? (
                      <>
                        <p className="font-medium text-foreground">Erased viewer</p>
                        <p className="mt-1 flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                          <Badge tone="neutral">Erased</Badge>
                          Address removed at the viewer&apos;s request
                        </p>
                      </>
                    ) : (
                      <>
                        <p className="font-medium text-foreground">{v.email}</p>
                        <p className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
                          <Badge tone={v.origin === 'forward' ? 'warning' : 'purple'}>
                            {v.origin === 'forward' ? 'Forwarded' : 'Invited'}
                          </Badge>
                          <span className="break-all">{domainOf(v.email)}</span>
                          {declined ? (
                            <span className="text-sm text-foreground">Declined tracking</span>
                          ) : null}
                        </p>
                      </>
                    )}
                  </th>
                  {declined ? (
                    <td colSpan={4} className="px-4 py-4 text-muted-foreground">
                      Declined tracking
                    </td>
                  ) : (
                    <>
                      <td className={num}>{formatNumber(v.opens ?? 0)}</td>
                      <td className={num}>{formatNumber(v.plays ?? 0)}</td>
                      <td className={cn(num, 'whitespace-nowrap')}>
                        {formatWatchTime(v.watchedMs ?? 0)}
                      </td>
                      <td className="px-4 py-4">
                        <MiniBars items={items} viewer={v} />
                      </td>
                    </>
                  )}
                  <td className="whitespace-nowrap px-4 py-4 text-muted-foreground">
                    <When ms={v.firstSeen} />
                  </td>
                  <td className="whitespace-nowrap px-4 py-4 text-muted-foreground">
                    <When ms={v.lastSeen} />
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {truncated ? (
        <p className="mt-3 text-sm text-muted-foreground">
          Showing {formatNumber(viewers.length)} most recent viewers. Totals and completion bars
          count everyone.
        </p>
      ) : null}
    </div>
  );
}
