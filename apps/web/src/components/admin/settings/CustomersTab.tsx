import { Building2, Pencil, Plus, Search, Trash2 } from 'lucide-react';
import { useDeferredValue, useRef, useState, type FormEvent } from 'react';
import { ConfirmDialog } from '@/components/admin/ConfirmDialog';
import { useDialogOpener } from '@/components/admin/dialog-focus';
import { ROW_DELETE_ATTR, useRowDeleteFocus } from '@/components/admin/list-focus';
import { AliasEditor } from '@/components/admin/settings/AliasEditor';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { EmptyState } from '@/components/ui/empty-state';
import { Input, Label } from '@/components/ui/input';
import { Skeleton } from '@/components/ui/skeleton';
import { toast } from '@/components/ui/toast';
import { useAdminCustomers, type AdminCustomer } from '@/lib/admin';
import { formatNumber } from '@/lib/format';
import { errorMessage, useCustomerActions } from '@/lib/portal';
import { includesText } from '@/lib/text';

const PAGE = 50;
const SHOWN_ALIASES = 3;

/** Case-insensitive match on the name or any alias. */
export function matchesCustomer(customer: Pick<AdminCustomer, 'name' | 'aliases'>, query: string) {
  return [customer.name, ...customer.aliases].some((text) => includesText(text, query));
}

function CustomerForm({
  customer,
  onClose,
  onCloseAutoFocus,
}: {
  /** Absent: a new customer. */
  customer: AdminCustomer | null;
  onClose: () => void;
  onCloseAutoFocus: (event: Event) => void;
}) {
  const actions = useCustomerActions();
  const [name, setName] = useState(customer?.name ?? '');
  const [aliases, setAliases] = useState<string[]>(customer?.aliases ?? []);
  const [error, setError] = useState<string | null>(null);
  const pending = actions.create.isPending || actions.update.isPending;

  const submit = (event: FormEvent) => {
    event.preventDefault();
    setError(null);
    const done = {
      onSuccess: () => {
        toast.success({ title: customer ? 'Customer saved' : `Added ${name.trim()}` });
        onClose();
      },
      onError: (err: unknown) => setError(errorMessage(err)),
    };
    if (customer) actions.update.mutate({ id: customer.id, name: name.trim(), aliases }, done);
    else actions.create.mutate({ name: name.trim(), aliases }, done);
  };

  return (
    <Dialog open onOpenChange={(open) => !open && !pending && onClose()}>
      <DialogContent className="max-w-xl" onCloseAutoFocus={onCloseAutoFocus}>
        <DialogHeader>
          <DialogTitle>{customer ? `Edit ${customer.name}` : 'Add a customer'}</DialogTitle>
          <DialogDescription>
            Videos that show or mention this name are marked as naming a customer.
          </DialogDescription>
        </DialogHeader>
        <form onSubmit={submit} className="grid gap-5">
          <div>
            <Label htmlFor="customer-name">Name</Label>
            <Input
              id="customer-name"
              value={name}
              maxLength={120}
              autoFocus
              onChange={(e) => setName(e.target.value)}
            />
          </div>
          <AliasEditor aliases={aliases} onChange={setAliases} />
          {error ? (
            <p role="alert" className="rounded-xl bg-danger-soft px-4 py-3 text-sm text-danger">
              {error}
            </p>
          ) : null}
          <DialogFooter>
            <Button variant="ghost" onClick={onClose} disabled={pending}>
              Cancel
            </Button>
            <Button type="submit" loading={pending} disabled={name.trim() === ''}>
              {customer ? 'Save customer' : 'Add customer'}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/** Customers and their aliases: the names the pipeline looks for in every video. */
export function CustomersTab() {
  const customers = useAdminCustomers();
  const actions = useCustomerActions();
  const [search, setSearch] = useState('');
  const query = useDeferredValue(search);
  const [limit, setLimit] = useState(PAGE);
  const [editing, setEditing] = useState<AdminCustomer | 'new' | null>(null);
  const [removing, setRemoving] = useState<AdminCustomer | null>(null);
  const [removeError, setRemoveError] = useState<string | null>(null);
  const customersTitleRef = useRef<HTMLHeadingElement>(null);
  const addRef = useRef<HTMLButtonElement>(null);
  const listRef = useRef<HTMLUListElement>(null);
  const customerDialog = useDialogOpener(() => [customersTitleRef.current]);
  const rowFocus = useRowDeleteFocus();

  const all = customers.data ?? [];
  const matches = all.filter((c) => matchesCustomer(c, query));

  return (
    <section aria-labelledby="customers-title" className="grid gap-6">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h2 ref={customersTitleRef} id="customers-title" className="text-xl">
            Customers
          </h2>
          <p className="mt-1 max-w-2xl text-sm text-muted-foreground">
            When a video names a customer, it can only be published to Customers. Aliases let the
            pipeline recognise other spellings.
          </p>
        </div>
        <Button
          ref={addRef}
          onClick={(event) => {
            customerDialog.capture(event.currentTarget);
            setEditing('new');
          }}
        >
          <Plus aria-hidden="true" />
          Add customer
        </Button>
      </div>

      <div className="relative max-w-md">
        <Search
          className="pointer-events-none absolute left-4 top-1/2 size-4 -translate-y-1/2 text-muted-foreground"
          aria-hidden="true"
        />
        <Input
          type="search"
          aria-label="Search customers"
          placeholder="Search by name or alias"
          value={search}
          onChange={(e) => {
            setSearch(e.target.value);
            setLimit(PAGE);
          }}
          className="pl-11"
        />
      </div>

      {customers.isPending ? (
        <Skeleton className="h-48 w-full rounded-3xl" />
      ) : customers.isError ? (
        <EmptyState
          icon={Building2}
          title="Customers could not be loaded"
          description={customers.error.message}
          action={<Button onClick={() => void customers.refetch()}>Try again</Button>}
        />
      ) : matches.length === 0 ? (
        <EmptyState
          icon={Building2}
          title={all.length === 0 ? 'No customers yet' : 'No customer matches'}
          description={
            all.length === 0
              ? 'Customers appear here when you confirm a name on the review screen, or add one above.'
              : 'Try another name or alias.'
          }
        />
      ) : (
        <>
          <ul
            ref={listRef}
            aria-label="Customers"
            className="overflow-hidden rounded-3xl border border-border bg-card"
          >
            {matches.slice(0, limit).map((c) => (
              <li
                key={c.id}
                className="flex flex-wrap items-center gap-x-4 gap-y-2 border-b border-border px-5 py-4 last:border-0"
              >
                <div className="min-w-0 flex-1 basis-60">
                  <p className="truncate text-base font-medium text-heading">{c.name}</p>
                  <p className="mt-0.5 text-sm text-muted-foreground">
                    {formatNumber(c.videoCount)} {c.videoCount === 1 ? 'video' : 'videos'}
                  </p>
                </div>
                <ul
                  aria-label={`Aliases of ${c.name}`}
                  className="flex min-w-0 flex-1 basis-60 flex-wrap gap-1.5"
                >
                  {c.aliases.slice(0, SHOWN_ALIASES).map((a) => (
                    <li
                      key={a}
                      className="max-w-48 truncate rounded-full bg-accent px-3 py-1 text-xs text-accent-foreground"
                    >
                      {a}
                    </li>
                  ))}
                  {c.aliases.length > SHOWN_ALIASES ? (
                    <li className="rounded-full bg-muted px-3 py-1 text-xs text-foreground">
                      +{c.aliases.length - SHOWN_ALIASES} more
                    </li>
                  ) : null}
                </ul>
                <div className="flex shrink-0 items-center gap-1">
                  <Button
                    variant="ghost"
                    size="icon"
                    aria-label={`Edit ${c.name}`}
                    onClick={(event) => {
                      customerDialog.capture(event.currentTarget);
                      setEditing(c);
                    }}
                  >
                    <Pencil aria-hidden="true" />
                  </Button>
                  <Button
                    variant="ghost"
                    size="icon"
                    aria-label={`Delete ${c.name}`}
                    className="text-danger"
                    {...{ [ROW_DELETE_ATTR]: '' }}
                    onClick={(event) => {
                      rowFocus.remember(event.currentTarget);
                      setRemoveError(null);
                      setRemoving(c);
                    }}
                  >
                    <Trash2 aria-hidden="true" />
                  </Button>
                </div>
              </li>
            ))}
          </ul>
          {matches.length > limit ? (
            <div className="flex justify-center">
              <Button variant="secondary" onClick={() => setLimit(limit + PAGE)}>
                Show more ({matches.length - limit} left)
              </Button>
            </div>
          ) : null}
        </>
      )}

      {editing ? (
        <CustomerForm
          key={editing === 'new' ? 'new' : editing.id}
          customer={editing === 'new' ? null : editing}
          onClose={() => setEditing(null)}
          onCloseAutoFocus={customerDialog.onCloseAutoFocus}
        />
      ) : null}

      <ConfirmDialog
        open={removing !== null}
        onOpenChange={(open) => !open && setRemoving(null)}
        title={`Delete ${removing?.name ?? 'customer'}?`}
        description={
          <>
            <p>
              Its name and aliases are no longer looked for in new videos. If the name turns up
              again, the review screen shows it as an unknown name and asks what to do with it.
            </p>
            {removing && removing.videoCount > 0 ? (
              <p className="font-medium text-warning-text">
                Linked to {formatNumber(removing.videoCount)} published{' '}
                {removing.videoCount === 1 ? 'video' : 'videos'}: a customer that videos use cannot
                be deleted.
              </p>
            ) : (
              <p>A customer that a video or a detection already uses cannot be deleted.</p>
            )}
          </>
        }
        confirmLabel="Delete customer"
        danger
        pending={actions.remove.isPending}
        error={removeError}
        onCloseAutoFocus={rowFocus.onCloseAutoFocus}
        onConfirm={() => {
          if (!removing) return;
          actions.remove.mutate(removing.id, {
            onSuccess: () => {
              rowFocus.arm(listRef.current, [addRef.current, customersTitleRef.current]);
              toast.success({ title: `${removing.name} deleted` });
              setRemoving(null);
            },
            onError: (error) => setRemoveError(errorMessage(error)),
          });
        }}
      />
    </section>
  );
}
