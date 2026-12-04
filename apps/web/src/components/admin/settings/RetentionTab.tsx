import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Button } from '@/components/ui/button';
import { Input, Label } from '@/components/ui/input';
import { Skeleton } from '@/components/ui/skeleton';
import { errorMessage, useSaveRetention, useSettings } from '@/lib/portal';

export const MIN_MONTHS = 1;
export const MAX_MONTHS = 60;

/** The months typed, when they are a whole number in range. */
export function parseMonths(text: string): number | null {
  if (!/^\d{1,3}$/.test(text.trim())) return null;
  const n = Number(text);
  return n >= MIN_MONTHS && n <= MAX_MONTHS ? n : null;
}

function RetentionForm({ current }: { current: number }) {
  const save = useSaveRetention();
  const [text, setText] = useState(String(current));
  const [error, setError] = useState<string | null>(null);
  const monthsRef = useRef<HTMLInputElement>(null);
  const submittedText = useRef<string | null>(null);
  // The same field stays mounted when the saved months arrive, so focus is not dropped.
  // A digit typed after Save, while the caret is still in the field, is kept.
  useEffect(() => {
    const sent = submittedText.current;
    const latest = monthsRef.current?.value;
    const submittedNumber = sent === null ? null : parseMonths(sent);
    if (sent !== null && latest !== undefined && latest !== sent && submittedNumber === current) {
      return;
    }
    setText(String(current));
  }, [current]);
  const months = parseMonths(text);
  const invalid = months === null;

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (months === null || save.isPending) return;
    // The save button disables while the request is in flight. Chrome then moves focus
    // to the page, so the caret is gone when the saved months arrive. Put it back first.
    submittedText.current = text;
    monthsRef.current?.focus();
    setError(null);
    save.mutate(months, {
      onError: (err) => setError(errorMessage(err)),
    });
  };

  return (
    <form onSubmit={submit} className="grid max-w-md gap-4">
      <div>
        <Label htmlFor="retention">Months to keep</Label>
        <Input
          ref={monthsRef}
          id="retention"
          type="number"
          inputMode="numeric"
          min={MIN_MONTHS}
          max={MAX_MONTHS}
          step={1}
          value={text}
          onChange={(e) => setText(e.target.value)}
          aria-invalid={invalid ? true : undefined}
          aria-describedby="retention-hint"
          className="max-w-40 tabular-nums"
        />
        <p
          id="retention-hint"
          className={
            invalid ? 'mt-1.5 text-sm text-danger' : 'mt-1.5 text-sm text-muted-foreground'
          }
        >
          A whole number from {MIN_MONTHS} to {MAX_MONTHS}.
        </p>
      </div>
      {error ? (
        <p role="alert" className="rounded-xl bg-danger-soft px-4 py-3 text-sm text-danger">
          {error}
        </p>
      ) : null}
      <div>
        <Button
          type="submit"
          loading={save.isPending}
          disabled={invalid || months === current}
          onMouseDown={(event) => {
            // Clicking would focus this button, which then disables and drops the caret.
            event.preventDefault();
          }}
        >
          Save retention
        </Button>
      </div>
    </form>
  );
}

/** How long viewing records and the audit log are kept. */
export function RetentionTab() {
  const settings = useSettings();
  return (
    <section aria-labelledby="retention-title" className="grid gap-6">
      <div>
        <h2 id="retention-title" className="text-xl">
          Retention
        </h2>
        <p className="mt-1 max-w-2xl text-sm text-muted-foreground">
          Viewing events (who opened and watched what, and when) and the audit log are deleted once
          they are older than this. Production runs that clean-up every day and removes them in
          batches. Development and end-to-end environments do not schedule that purge.
        </p>
      </div>
      <div className="grid max-w-2xl gap-2 rounded-3xl border border-border bg-card p-6 text-sm">
        <p className="font-medium text-heading">What is deleted</p>
        <ul className="list-disc pl-5 text-muted-foreground">
          <li>Viewing events and the viewer timeline of every screening.</li>
          <li>Audit log entries.</li>
        </ul>
        <p className="mt-2 font-medium text-heading">What stays</p>
        <p className="text-muted-foreground">
          Totals per screening (opens, plays, watch time), videos, customers and screenings
          themselves. Sign-in codes (24 hours) and notifications you have read (90 days) are deleted
          on their own schedule, whatever you set here.
        </p>
      </div>
      {settings.isPending ? (
        <Skeleton className="h-32 w-full max-w-md rounded-3xl" />
      ) : settings.isError ? (
        <p role="alert" className="text-sm text-danger">
          {settings.error.message}
        </p>
      ) : (
        <RetentionForm current={settings.data.retentionMonths} />
      )}
    </section>
  );
}
