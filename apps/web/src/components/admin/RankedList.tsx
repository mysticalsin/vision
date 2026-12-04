import type { ReactNode } from 'react';
import { Link } from 'react-router';
import { formatNumber } from '@/lib/format';

export interface RankedRow {
  key: string;
  label: string;
  value: number;
  /** Small text under the label. */
  detail?: string;
  to?: string;
}

/** Each bar's width as a share of the largest value (0 to 100). A list of zeros has no bars. */
export function barWidths(values: readonly number[]): number[] {
  const max = Math.max(0, ...values);
  return values.map((v) => (max > 0 ? Math.round((v / max) * 100) : 0));
}

/** A ranked list with a CSS bar behind each figure. The number is always written out: the bar is decoration. */
export function RankedList({
  title,
  unit,
  unitOne,
  rows,
  empty,
  headingLevel: Heading = 'h2',
  wrapLabel = false,
}: {
  title: string;
  /** What the figure counts, for assistive tech and the visible caption: "plays", "screenings". */
  unit: string;
  /** The singular, for a figure of exactly one. */
  unitOne: string;
  rows: readonly RankedRow[];
  empty: ReactNode;
  headingLevel?: 'h2' | 'h3';
  /** Wrap the label. An ellipsis would hide the end, which is where a short id sits. */
  wrapLabel?: boolean;
}) {
  const widths = barWidths(rows.map((r) => r.value));
  return (
    <section
      aria-label={title}
      className="grid min-w-0 content-start gap-4 rounded-3xl border border-border bg-card p-6 shadow-card"
    >
      <Heading className="text-lg">{title}</Heading>
      {rows.length === 0 ? (
        <p className="text-sm text-muted-foreground">{empty}</p>
      ) : (
        <ol className="grid min-w-0 gap-4">
          {rows.map((r, i) => (
            <li key={r.key} className="grid min-w-0 gap-1.5">
              <div className="flex min-w-0 items-baseline justify-between gap-3">
                <span
                  className={
                    wrapLabel
                      ? 'min-w-0 flex-1 text-sm font-medium break-words whitespace-normal text-foreground'
                      : 'min-w-0 truncate text-sm font-medium text-foreground'
                  }
                >
                  <span className="mr-2 tabular-nums text-muted-foreground">{i + 1}.</span>
                  {r.to ? (
                    <Link to={r.to} className="text-heading hover:underline">
                      {r.label}
                    </Link>
                  ) : (
                    r.label
                  )}
                </span>
                <span className="shrink-0 text-sm font-bold tabular-nums text-heading">
                  {formatNumber(r.value)}{' '}
                  <span className="font-normal text-muted-foreground">
                    {r.value === 1 ? unitOne : unit}
                  </span>
                </span>
              </div>
              <div aria-hidden="true" className="h-2 overflow-hidden rounded-full bg-accent">
                <div
                  className="h-full rounded-full bg-primary transition-[width] duration-200 ease-out motion-reduce:transition-none"
                  style={{ width: `${widths[i] ?? 0}%` }}
                />
              </div>
              {r.detail ? <p className="text-xs text-muted-foreground">{r.detail}</p> : null}
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}
