import { Globe, Plus, Trash2 } from 'lucide-react';
import { useRef, useState, type FormEvent } from 'react';
import { ConfirmDialog } from '@/components/admin/ConfirmDialog';
import { ROW_DELETE_ATTR, useRowDeleteFocus } from '@/components/admin/list-focus';
import { Button } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/empty-state';
import { Input, Label } from '@/components/ui/input';
import { Skeleton } from '@/components/ui/skeleton';
import { toast } from '@/components/ui/toast';
import { ApiError } from '@/lib/api';
import { formatDate, formatNumber } from '@/lib/format';
import { errorMessage, useDomainActions, useDomains, useStaff, type StaffRow } from '@/lib/portal';

const DOMAIN_FORMAT_HINT = 'Enter a domain such as example.com';

function validationMessages(error: ApiError): string[] {
  const details = error.details;
  if (!details || typeof details !== 'object') return [];
  const issues = (details as { issues?: unknown }).issues;
  if (!Array.isArray(issues)) return [];
  return issues.flatMap((issue) => {
    if (!issue || typeof issue !== 'object') return [];
    const message = (issue as { message?: unknown }).message;
    return typeof message === 'string' && message !== '' ? [message] : [];
  });
}

/** True only when every issue is the domain pattern failure. */
function isDomainFormatError(error: ApiError): boolean {
  const messages = validationMessages(error);
  return messages.length > 0 && messages.every((message) => message === 'Invalid domain');
}

/**
 * An invalid domain shape gets a format hint. Any other validation issue is shown as
 * written, and a conflict or other failure keeps the server's message.
 */
export function domainCreateError(error: unknown): string {
  if (error instanceof ApiError && error.code === 'validation' && isDomainFormatError(error)) {
    return DOMAIN_FORMAT_HINT;
  }
  if (error instanceof ApiError && error.code === 'validation') {
    const messages = validationMessages(error);
    if (messages.length > 0) return messages.join(' ');
  }
  return errorMessage(error);
}

/** Accounts whose address ends in `@domain`. */
export const accountsOn = (domain: string, staff: readonly Pick<StaffRow, 'email'>[]) =>
  staff.filter((s) => s.email.toLowerCase().endsWith(`@${domain.toLowerCase()}`)).length;

/** The count on a domain row. One is singular; zero and every other count stay plural. */
export function accountCountPhrase(count: number): string {
  return `${formatNumber(count)} ${count === 1 ? 'account' : 'accounts'}`;
}

/** Email domains whose staff may sign in. Removing one stops new sign-ins; accounts already created stay. */
export function DomainsTab() {
  const domains = useDomains();
  const staff = useStaff();
  const actions = useDomainActions();
  const [domain, setDomain] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [removing, setRemoving] = useState<string | null>(null);
  const [removeError, setRemoveError] = useState<string | null>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const addRef = useRef<HTMLButtonElement>(null);
  const listRef = useRef<HTMLUListElement>(null);
  const rowFocus = useRowDeleteFocus();
  const affected = removing ? accountsOn(removing, staff.items) : 0;

  const add = (event: FormEvent) => {
    event.preventDefault();
    setError(null);
    actions.create.mutate(domain.trim().toLowerCase(), {
      onSuccess: () => {
        setError(null);
        toast.success({ title: `${domain.trim().toLowerCase()} can now sign in` });
        setDomain('');
      },
      onError: (err) => setError(domainCreateError(err)),
    });
  };

  return (
    <section aria-labelledby="domains-title" className="grid gap-6">
      <div>
        <h2 ref={headingRef} id="domains-title" className="text-xl">
          Sign-in domains
        </h2>
        <p className="mt-1 max-w-2xl text-sm text-muted-foreground">
          Staff sign in with a code sent to their work email, and only addresses on these domains
          can ask for one. Amaris and Mantu are already listed. Add another Mantu Group entity here.
        </p>
      </div>

      <form onSubmit={add} className="flex flex-wrap items-start gap-3">
        <div className="min-w-56 max-w-md flex-1">
          <Label htmlFor="new-domain">New domain</Label>
          <Input
            id="new-domain"
            value={domain}
            placeholder="example.com"
            inputMode="url"
            autoCapitalize="none"
            onChange={(e) => setDomain(e.target.value)}
            aria-invalid={error ? true : undefined}
            aria-describedby={error ? 'new-domain-error' : undefined}
          />
          {error ? (
            <p id="new-domain-error" role="alert" className="mt-1.5 text-sm text-danger">
              {error}
            </p>
          ) : null}
        </div>
        <Button
          ref={addRef}
          type="submit"
          className="mt-[1.85rem]"
          loading={actions.create.isPending}
          disabled={domain.trim() === ''}
        >
          <Plus aria-hidden="true" />
          Add domain
        </Button>
      </form>

      {domains.isPending ? (
        <Skeleton className="h-28 w-full rounded-3xl" />
      ) : domains.isError ? (
        <EmptyState
          icon={Globe}
          title="Domains could not be loaded"
          description={domains.error.message}
          action={<Button onClick={() => void domains.refetch()}>Try again</Button>}
        />
      ) : domains.data.length === 0 ? (
        <EmptyState
          icon={Globe}
          title="No domain allowed"
          description="Nobody new can sign in until you add a domain above."
        />
      ) : (
        <ul
          ref={listRef}
          aria-label="Sign-in domains"
          className="overflow-hidden rounded-3xl border border-border bg-card"
        >
          {domains.data.map((d) => (
            <li
              key={d.domain}
              className="flex flex-wrap items-center gap-3 border-b border-border px-5 py-4 last:border-0"
            >
              <div className="min-w-0 flex-1">
                <p className="truncate text-base font-medium text-heading">{d.domain}</p>
                <p className="mt-0.5 text-sm text-muted-foreground">
                  Added {formatDate(d.createdAt)}
                  {staff.loading
                    ? ''
                    : ` · ${accountCountPhrase(accountsOn(d.domain, staff.items))}`}
                </p>
              </div>
              <Button
                variant="ghost"
                size="icon"
                aria-label={`Remove ${d.domain}`}
                className="text-danger"
                {...{ [ROW_DELETE_ATTR]: '' }}
                onClick={(event) => {
                  rowFocus.remember(event.currentTarget);
                  setRemoveError(null);
                  setRemoving(d.domain);
                }}
              >
                <Trash2 aria-hidden="true" />
              </Button>
            </li>
          ))}
        </ul>
      )}

      <ConfirmDialog
        open={removing !== null}
        onOpenChange={(open) => !open && setRemoving(null)}
        title={`Remove ${removing ?? 'this domain'}?`}
        description={
          <>
            <p>Nobody with an address on this domain can ask for a sign-in code any more.</p>
            {affected > 0 ? (
              <p className="font-medium text-warning-text">
                {affected} {affected === 1 ? 'account uses' : 'accounts use'} this domain. They keep
                their account and any session already open, but cannot sign in again.
              </p>
            ) : null}
          </>
        }
        confirmLabel="Remove domain"
        danger
        pending={actions.remove.isPending}
        error={removeError}
        onCloseAutoFocus={rowFocus.onCloseAutoFocus}
        onConfirm={() => {
          if (!removing) return;
          actions.remove.mutate(removing, {
            onSuccess: () => {
              rowFocus.arm(listRef.current, [addRef.current, headingRef.current]);
              toast.success({ title: `${removing} removed` });
              setRemoving(null);
            },
            onError: (err) => setRemoveError(errorMessage(err)),
          });
        }}
      />
    </section>
  );
}
