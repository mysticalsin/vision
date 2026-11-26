import { PrivacyIdentitySchema } from '@vision/core';
import { Download, Eraser, ShieldCheck } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { Link } from 'react-router';
import { PageHeader } from '@/components/shell/PageHeader';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input, Label } from '@/components/ui/input';
import { toast } from '@/components/ui/toast';
import { downloadExport, errorMessage, useEraseData, type EraseResult } from '@/lib/portal';

/** The identity as the server will read it, or null when it is empty or longer than 1024 characters. */
export function normalisedEmail(text: string): string | null {
  const parsed = PrivacyIdentitySchema.safeParse(text);
  return parsed.success ? parsed.data : null;
}

/**
 * Whether the retyped text is the same identity. `email` may already be folded, and that fold
 * can be longer than 1024 characters, so it is compared as given when it no longer fits the field.
 */
export const confirmsEmail = (email: string, retyped: string) => {
  const typed = normalisedEmail(retyped);
  if (typed === null) return false;
  return typed === email || typed === normalisedEmail(email);
};

function EraseDialog({
  email,
  typed,
  onClose,
}: {
  /** Folded identity, shown in the title. */
  email: string;
  /** The text the person typed. Sent as entered so a fold that grows still fits the 1024 limit. */
  typed: string;
  onClose: (result: EraseResult | null) => void;
}) {
  const erase = useEraseData();
  const [retyped, setRetyped] = useState('');
  const [error, setError] = useState<string | null>(null);
  const ready = confirmsEmail(email, retyped);

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (!ready) return;
    setError(null);
    erase.mutate(
      { email: typed, confirm: retyped },
      {
        onSuccess: (result) => onClose(result),
        // A staff address answers 409 "Staff accounts are managed in Users": shown as the server wrote it.
        onError: (err) => setError(errorMessage(err)),
      },
    );
  };

  return (
    <Dialog open onOpenChange={(open) => !open && !erase.isPending && onClose(null)}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle className="break-all">Erase data for {email}?</DialogTitle>
          <DialogDescription asChild>
            <div className="grid gap-3">
              <p>This cannot be undone. Vision will:</p>
              <ul className="list-disc pl-5">
                <li>replace the address in every screening it watched with “erased”;</li>
                <li>delete its viewing timeline, sessions, sign-in codes and invitations;</li>
                <li>delete notifications that quote it and remove it from audit entries.</li>
              </ul>
              <p>
                Screening totals (opens, plays, watch time) stay, without the name. Staff accounts
                are not erased here: manage them in{' '}
                <Link to="/admin/users" className="text-link underline">
                  Users
                </Link>
                .
              </p>
            </div>
          </DialogDescription>
        </DialogHeader>
        <form onSubmit={submit} className="grid gap-4">
          <div>
            <Label htmlFor="erase-confirm">Type the address again to confirm</Label>
            <Input
              id="erase-confirm"
              type="text"
              autoComplete="off"
              autoCapitalize="none"
              spellCheck={false}
              value={retyped}
              onChange={(e) => setRetyped(e.target.value)}
              aria-describedby={error ? 'erase-error' : undefined}
              aria-invalid={error ? true : undefined}
            />
          </div>
          {error ? (
            <p
              id="erase-error"
              role="alert"
              className="rounded-xl bg-danger-soft px-4 py-3 text-sm text-danger"
            >
              {error}
            </p>
          ) : null}
          <DialogFooter>
            <Button variant="ghost" onClick={() => onClose(null)} disabled={erase.isPending}>
              Keep data
            </Button>
            <Button type="submit" variant="danger" loading={erase.isPending} disabled={!ready}>
              <Eraser aria-hidden="true" />
              Erase data
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/** Data-subject requests: export or erase everything held for an external viewer's address. */
export default function PrivacyPage() {
  const [text, setText] = useState('');
  const [touched, setTouched] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [exportError, setExportError] = useState<string | null>(null);
  const [erasing, setErasing] = useState(false);
  const [result, setResult] = useState<{ email: string; viewers: number } | null>(null);
  const email = normalisedEmail(text);
  const invalid = touched && text.trim() !== '' && email === null;

  const doExport = async () => {
    if (!email) return;
    setExporting(true);
    setExportError(null);
    try {
      await downloadExport(text);
      toast.success({ title: 'Export downloaded', description: 'vision-export.json' });
    } catch (err) {
      setExportError(errorMessage(err));
    } finally {
      setExporting(false);
    }
  };

  return (
    <>
      <PageHeader
        title="Privacy"
        description="Export or erase everything Vision holds for an email address, for example after a request from a viewer."
      />
      <div className="grid max-w-2xl gap-6">
        <form
          onSubmit={(e) => {
            e.preventDefault();
            setTouched(true);
            void doExport();
          }}
          className="grid gap-5 rounded-3xl border border-border bg-card p-6 shadow-card sm:p-8"
        >
          <div>
            <Label htmlFor="privacy-email">Email address</Label>
            <Input
              id="privacy-email"
              type="text"
              autoComplete="off"
              autoCapitalize="none"
              spellCheck={false}
              placeholder="name@company.com"
              value={text}
              onChange={(e) => {
                setText(e.target.value);
                setResult(null);
                setExportError(null);
              }}
              onBlur={() => setTouched(true)}
              aria-invalid={invalid ? true : undefined}
              aria-describedby="privacy-hint"
            />
            <p
              id="privacy-hint"
              className={
                invalid ? 'mt-1.5 text-sm text-danger' : 'mt-1.5 text-sm text-muted-foreground'
              }
            >
              {invalid
                ? 'Enter the identity. It can be at most 1024 characters.'
                : 'The person who watched a screening, not a Mantu colleague.'}
            </p>
          </div>

          {exportError ? (
            <p role="alert" className="rounded-xl bg-danger-soft px-4 py-3 text-sm text-danger">
              {exportError}
            </p>
          ) : null}

          <div className="flex flex-wrap gap-3">
            <Button type="submit" variant="secondary" loading={exporting} disabled={!email}>
              <Download aria-hidden="true" />
              Export data
            </Button>
            <Button variant="danger" disabled={!email} onClick={() => setErasing(true)}>
              <Eraser aria-hidden="true" />
              Erase data
            </Button>
          </div>
        </form>

        <div aria-live="polite">
          {result ? (
            <div className="flex items-start gap-3 rounded-2xl bg-success-soft px-5 py-4 text-success-text">
              <ShieldCheck className="mt-0.5 size-5 shrink-0" aria-hidden="true" />
              <p className="min-w-0 break-all text-sm font-medium">
                Data erased for {result.email}.{' '}
                {result.viewers === 0
                  ? 'No viewer record held this address.'
                  : `${result.viewers} viewer ${result.viewers === 1 ? 'record was' : 'records were'} anonymised.`}
              </p>
            </div>
          ) : null}
        </div>
      </div>

      {erasing && email ? (
        <EraseDialog
          email={email}
          typed={text}
          onClose={(done) => {
            setErasing(false);
            if (done) {
              setResult({ email, viewers: done.viewers });
              setText('');
              setTouched(false);
            }
          }}
        />
      ) : null}
    </>
  );
}
