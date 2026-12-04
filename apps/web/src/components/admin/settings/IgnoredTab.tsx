import { Plus, Trash2, UserRoundX } from 'lucide-react';
import { useRef, useState, type FormEvent } from 'react';
import { ConfirmDialog } from '@/components/admin/ConfirmDialog';
import { ROW_DELETE_ATTR, useRowDeleteFocus } from '@/components/admin/list-focus';
import { Button } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/empty-state';
import { Input, Label } from '@/components/ui/input';
import { Skeleton } from '@/components/ui/skeleton';
import { toast } from '@/components/ui/toast';
import { errorMessage, useIgnoredActions, useIgnoredOrgs, type IgnoredOrg } from '@/lib/portal';

/** Organisations that show up in videos but are not customers (partners, tools, Mantu itself). */
export function IgnoredTab() {
  const list = useIgnoredOrgs();
  const actions = useIgnoredActions();
  const [name, setName] = useState('');
  const [reason, setReason] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [removing, setRemoving] = useState<IgnoredOrg | null>(null);
  const [removeError, setRemoveError] = useState<string | null>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const addRef = useRef<HTMLButtonElement>(null);
  const listRef = useRef<HTMLUListElement>(null);
  const rowFocus = useRowDeleteFocus();

  const add = (event: FormEvent) => {
    event.preventDefault();
    setError(null);
    actions.create.mutate(
      { name: name.trim(), ...(reason.trim() ? { reason: reason.trim() } : {}) },
      {
        onSuccess: () => {
          toast.success({ title: `${name.trim()} will no longer be flagged` });
          setName('');
          setReason('');
        },
        onError: (err) => setError(errorMessage(err)),
      },
    );
  };

  return (
    <section aria-labelledby="ignored-title" className="grid gap-6">
      <div>
        <h2 ref={headingRef} id="ignored-title" className="text-xl">
          Not a customer
        </h2>
        <p className="mt-1 max-w-2xl text-sm text-muted-foreground">
          Names on this list are not suggested as new customers when they appear in a video. Add
          partners, suppliers and tools that show up often.
        </p>
      </div>

      <form
        onSubmit={add}
        className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_minmax(0,1.5fr)_auto] sm:items-start"
      >
        <div>
          <Label htmlFor="ignored-name">Organisation</Label>
          <Input
            id="ignored-name"
            value={name}
            maxLength={120}
            onChange={(e) => setName(e.target.value)}
            aria-invalid={error ? true : undefined}
            aria-describedby={error ? 'ignored-error' : undefined}
          />
        </div>
        <div>
          <Label htmlFor="ignored-reason">Reason (optional)</Label>
          <Input
            id="ignored-reason"
            value={reason}
            maxLength={500}
            onChange={(e) => setReason(e.target.value)}
          />
        </div>
        <Button
          ref={addRef}
          type="submit"
          className="sm:mt-[1.85rem]"
          loading={actions.create.isPending}
          disabled={name.trim() === ''}
        >
          <Plus aria-hidden="true" />
          Add to list
        </Button>
        {error ? (
          <p id="ignored-error" role="alert" className="text-sm text-danger sm:col-span-3">
            {error}
          </p>
        ) : null}
      </form>

      {list.isPending ? (
        <Skeleton className="h-32 w-full rounded-3xl" />
      ) : list.isError ? (
        <EmptyState
          icon={UserRoundX}
          title="The list could not be loaded"
          description={list.error.message}
          action={<Button onClick={() => void list.refetch()}>Try again</Button>}
        />
      ) : list.data.length === 0 ? (
        <EmptyState
          icon={UserRoundX}
          title="Nothing on the list"
          description="When you dismiss a detected name on the review screen, you can add it here to stop it coming back."
        />
      ) : (
        <ul
          ref={listRef}
          aria-label="Not a customer"
          className="overflow-hidden rounded-3xl border border-border bg-card"
        >
          {list.data.map((org) => (
            <li
              key={org.id}
              className="flex flex-wrap items-center gap-3 border-b border-border px-5 py-4 last:border-0"
            >
              <div className="min-w-0 flex-1">
                <p className="truncate text-base font-medium text-heading">{org.name}</p>
                <p className="mt-0.5 text-sm text-muted-foreground">
                  {org.reason ?? 'No reason given'}
                </p>
              </div>
              <Button
                variant="ghost"
                size="icon"
                aria-label={`Remove ${org.name} from the list`}
                className="text-danger"
                {...{ [ROW_DELETE_ATTR]: '' }}
                onClick={(event) => {
                  rowFocus.remember(event.currentTarget);
                  setRemoveError(null);
                  setRemoving(org);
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
        title={`Remove ${removing?.name ?? 'this organisation'}?`}
        description={
          <p>
            It can be suggested as a customer again the next time it appears in a video. Videos
            already reviewed do not change.
          </p>
        }
        confirmLabel="Remove from list"
        danger
        pending={actions.remove.isPending}
        error={removeError}
        onCloseAutoFocus={rowFocus.onCloseAutoFocus}
        onConfirm={() => {
          if (!removing) return;
          actions.remove.mutate(removing.id, {
            onSuccess: () => {
              rowFocus.arm(listRef.current, [addRef.current, headingRef.current]);
              toast.success({ title: `${removing.name} removed` });
              setRemoving(null);
            },
            onError: (err) => setRemoveError(errorMessage(err)),
          });
        }}
      />
    </section>
  );
}
