import { TriangleAlert } from 'lucide-react';
import { useId } from 'react';
import { Input } from '@/components/ui/input';
import { cn } from '@/lib/cn';
import { formatDate } from '@/lib/format';
import {
  customDateBounds,
  endOfDay,
  isDateWithin,
  resolvedExpiryText,
  type ExpiryInput,
} from '@/lib/shares';

/** What the builder holds: a custom date stays text (`YYYY-MM-DD`) until it is valid. */
export type ExpiryChoice =
  { kind: 'days'; days: 7 | 15 | 30 } | { kind: 'date'; value: string } | { kind: 'never' };

const OPTIONS: { key: string; label: string; choice: ExpiryChoice }[] = [
  { key: '7', label: '7 days', choice: { kind: 'days', days: 7 } },
  { key: '15', label: '15 days', choice: { kind: 'days', days: 15 } },
  { key: '30', label: '30 days', choice: { kind: 'days', days: 30 } },
  { key: 'date', label: 'Custom date', choice: { kind: 'date', value: '' } },
  { key: 'never', label: 'Never', choice: { kind: 'never' } },
];

const keyOf = (c: ExpiryChoice) => (c.kind === 'days' ? String(c.days) : c.kind);

/** Why a custom date cannot be used, or null. */
export function expiryProblem(choice: ExpiryChoice, now: number = Date.now()): string | null {
  if (choice.kind !== 'date') return null;
  const { min, max } = customDateBounds(now);
  if (!choice.value) return 'Choose the last day the link works.';
  return isDateWithin(choice.value, min, max)
    ? null
    : `Choose a date between ${resolvedExpiryText(min) ?? formatDate(now)} and ${resolvedExpiryText(max) ?? formatDate(now)}.`;
}

/** The request body for a valid choice. */
export function toExpiryInput(choice: ExpiryChoice): ExpiryInput | null {
  if (choice.kind !== 'date') return choice;
  const at = endOfDay(choice.value);
  return at === null ? null : { kind: 'date', at };
}

const DAY = 86_400_000;

/** One line saying when the link stops working. */
export function describeExpiry(choice: ExpiryChoice, now: number = Date.now()): string {
  switch (choice.kind) {
    case 'never':
      return 'Never expires';
    case 'days':
      return `Expires ${formatDate(now + choice.days * DAY)}`;
    case 'date': {
      const text = resolvedExpiryText(choice.value);
      return text === null ? 'Choose an expiry date' : `Expires ${text}`;
    }
  }
}

/**
 * Segmented choice of expiry: 7, 15 or 30 days, a custom date (tomorrow to five years out) or never.
 * Real radio inputs sit invisibly over their labels, so keyboard, touch and screen readers get native behaviour.
 */
export function ExpiryPicker({
  value,
  onChange,
}: {
  value: ExpiryChoice;
  onChange: (next: ExpiryChoice) => void;
}) {
  const name = useId();
  // Recomputed every render: a page left open past midnight must not offer yesterday as "tomorrow".
  const bounds = customDateBounds();
  const problem = value.kind === 'date' && value.value ? expiryProblem(value) : null;
  const hintId = useId();
  const errorId = useId();

  return (
    <div className="grid gap-4">
      <fieldset>
        <legend className="sr-only">Expiry</legend>
        <div className="grid grid-cols-2 gap-1 rounded-3xl bg-muted p-1 sm:inline-grid sm:grid-cols-5 sm:rounded-full">
          {OPTIONS.map((o) => {
            const checked = keyOf(value) === o.key;
            return (
              <label
                key={o.key}
                className={cn(
                  'relative inline-flex h-10 cursor-pointer items-center justify-center rounded-full px-4 text-sm font-medium whitespace-nowrap transition-[background-color,color,box-shadow] duration-150 has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-ring',
                  checked
                    ? 'bg-card text-heading shadow-sm'
                    : 'text-muted-foreground hover:text-foreground',
                )}
              >
                <input
                  type="radio"
                  name={name}
                  value={o.key}
                  checked={checked}
                  onChange={() =>
                    onChange(
                      o.choice.kind === 'date'
                        ? { kind: 'date', value: value.kind === 'date' ? value.value : '' }
                        : o.choice,
                    )
                  }
                  className="absolute inset-0 cursor-pointer opacity-0"
                />
                {o.label}
              </label>
            );
          })}
        </div>
      </fieldset>

      {value.kind === 'date' ? (
        <div className="max-w-xs">
          <label htmlFor={`${name}-date`} className="mb-2 block text-sm font-medium">
            Expiry date
          </label>
          <Input
            id={`${name}-date`}
            type="date"
            min={bounds.min}
            max={bounds.max}
            value={value.value}
            aria-invalid={problem ? true : undefined}
            aria-describedby={problem ? `${hintId} ${errorId}` : hintId}
            onChange={(e) => onChange({ kind: 'date', value: e.target.value })}
          />
          <p id={hintId} className="mt-2 text-sm text-muted-foreground">
            The link works until 23:59:59 UTC on that day. Choose from tomorrow up to five years
            ahead.
          </p>
          {value.value && !problem ? (
            <p className="mt-2 text-sm text-foreground" data-testid="resolved-expiry">
              {describeExpiry(value)}
            </p>
          ) : null}
          {problem ? (
            <p id={errorId} role="alert" className="mt-2 text-sm text-danger">
              {problem}
            </p>
          ) : null}
        </div>
      ) : null}

      {value.kind === 'never' ? (
        <p className="flex max-w-xl items-start gap-3 rounded-2xl bg-warning-soft px-4 py-3 text-sm text-warning-text">
          <TriangleAlert className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
          Lifetime links stay valid until revoked. Anyone with the link and an invited email can
          watch until you revoke it.
        </p>
      ) : null}
    </div>
  );
}
