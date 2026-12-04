import {
  Search,
  ShieldCheck,
  ShieldOff,
  UserCheck,
  UserRoundX,
  Users as UsersIcon,
} from 'lucide-react';
import { useQueryClient } from '@tanstack/react-query';
import { useDeferredValue, useId, useRef, useState, type RefObject } from 'react';
import { Link } from 'react-router';
import { ConfirmDialog } from '@/components/admin/ConfirmDialog';
import { When } from '@/components/share/When';
import { PageHeader } from '@/components/shell/PageHeader';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { EmptyState } from '@/components/ui/empty-state';
import { Input, Label } from '@/components/ui/input';
import { Skeleton } from '@/components/ui/skeleton';
import { toast } from '@/components/ui/toast';
import { useSetUserRoles, useAccessRoles } from '@/lib/access';
import { useMe } from '@/lib/auth';
import { ME_KEY } from '@/lib/query';
import { assignedRoleLabel } from '@/lib/roles';
import { errorMessage, usePatchUser, useStaff, type StaffRow } from '@/lib/portal';
import { includesText } from '@/lib/text';

type Change = { kind: 'role'; to: 'admin' | 'member' } | { kind: 'disabled'; to: boolean };

function UserActions({
  user,
  self,
  disabled,
  triggerKey,
  returnKey,
  returnRef,
  onOpen,
  onAssign,
}: {
  user: StaffRow;
  self: boolean;
  disabled: boolean;
  /** Stable id of this row's Roles button, so Escape can return to the one that opened the dialog. */
  triggerKey: string;
  returnKey: string | null;
  returnRef: RefObject<HTMLButtonElement | null>;
  onOpen: (user: StaffRow, change: Change) => void;
  onAssign: (user: StaffRow, triggerKey: string) => void;
}) {
  const selfDisableId = useId();
  const blocked = self && !disabled;
  return (
    <div className="flex flex-wrap gap-2 lg:justify-end">
      <Button
        variant="secondary"
        size="sm"
        aria-label={`${user.role === 'admin' ? 'Make member' : 'Make admin'}: ${user.name || user.email}`}
        onClick={() =>
          onOpen(user, { kind: 'role', to: user.role === 'admin' ? 'member' : 'admin' })
        }
      >
        {user.role === 'admin' ? (
          <ShieldOff aria-hidden="true" />
        ) : (
          <ShieldCheck aria-hidden="true" />
        )}
        {user.role === 'admin' ? 'Make member' : 'Make admin'}
      </Button>
      <Button
        variant="secondary"
        size="sm"
        ref={returnKey === triggerKey ? returnRef : undefined}
        aria-label={`Assign roles: ${user.name || user.email}`}
        onClick={() => onAssign(user, triggerKey)}
      >
        Roles
      </Button>
      <Button
        variant="secondary"
        size="sm"
        disabled={blocked}
        aria-describedby={blocked ? selfDisableId : undefined}
        aria-label={`${disabled ? 'Enable' : 'Disable'} account: ${user.name || user.email}`}
        onClick={() => onOpen(user, { kind: 'disabled', to: !disabled })}
      >
        {disabled ? <UserCheck aria-hidden="true" /> : <UserRoundX aria-hidden="true" />}
        {disabled ? 'Enable' : 'Disable'}
      </Button>
      {blocked ? (
        <p id={selfDisableId} className="basis-full text-sm text-muted-foreground lg:text-right">
          You cannot disable your own account
        </p>
      ) : null}
    </div>
  );
}

interface Pending {
  user: StaffRow;
  change: Change;
}

/** Name or email contains the query, ignoring case and accents. */
export function matchesUser(user: Pick<StaffRow, 'name' | 'email'>, query: string) {
  return includesText(user.name, query) || includesText(user.email, query);
}

export function copyFor({ user, change }: Pending) {
  const who = user.name || user.email;
  if (change.kind === 'role' && change.to === 'admin')
    return {
      title: `Make ${who} an admin?`,
      body: 'Admins upload and publish videos, see every screening, and manage users and settings.',
      confirm: 'Make admin',
      danger: false,
      done: `${who} is now an admin`,
    };
  if (change.kind === 'role')
    return {
      title: `Make ${who} a member?`,
      body: 'They lose access to the admin area straight away. Their screenings stay as they are.',
      confirm: 'Make member',
      danger: true,
      done: `${who} is now a member`,
    };
  if (change.to)
    return {
      title: `Disable ${who}?`,
      body: 'Their screenings stop.',
      confirm: 'Disable account',
      danger: true,
      done: `${who} disabled`,
    };
  return {
    title: `Enable ${who}?`,
    body: 'They can sign in again with a code sent to their work email.',
    confirm: 'Enable account',
    danger: false,
    done: `${who} enabled`,
  };
}

const th = 'px-4 py-3 text-left text-xs font-medium uppercase tracking-wide text-muted-foreground';

const STAFF_ACCESS = '/admin/settings?tab=privacy&part=staff-access';

/** How a second person gets in. One sentence, shown when nobody else is here yet. */
function TeammateAccessNote() {
  return (
    <p className="max-w-2xl text-sm text-muted-foreground">
      A teammate signs in with an email code once their email domain is allowed in{' '}
      <Link to={STAFF_ACCESS} className="text-link underline">
        Settings, Privacy and security, Staff access
      </Link>
      .
    </p>
  );
}

/** Staff accounts: who they are, their role, and whether they can sign in. */
export default function UsersPage() {
  const me = useMe().data;
  const staff = useStaff();
  const patch = usePatchUser();
  const client = useQueryClient();
  const [search, setSearch] = useState('');
  const query = useDeferredValue(search);
  const [pending, setPending] = useState<Pending | null>(null);
  const [assign, setAssign] = useState<StaffRow | null>(null);
  const assignReturnKey = useRef<string | null>(null);
  const assignReturnRef = useRef<HTMLButtonElement | null>(null);
  const [error, setError] = useState<string | null>(null);
  const rows = staff.items.filter((u) => matchesUser(u, query));
  const copy = pending ? copyFor(pending) : null;
  const losesOwnAccess =
    pending !== null &&
    pending.user.id === me?.id &&
    (pending.change.kind === 'disabled' ? pending.change.to : pending.change.to === 'member');
  const onlyCaller = staff.items.length === 1 && staff.items[0]?.id === me?.id;
  const showJoin = !staff.loading && !staff.isError && (staff.items.length === 0 || onlyCaller);

  const open = (user: StaffRow, change: Change) => {
    setError(null);
    setPending({ user, change });
  };
  const openAssign = (user: StaffRow, triggerKey: string) => {
    assignReturnKey.current = triggerKey;
    setAssign(user);
  };

  return (
    <>
      <PageHeader title="Users" />

      <div className="relative mb-6 max-w-md">
        <Search
          className="pointer-events-none absolute left-4 top-1/2 size-4 -translate-y-1/2 text-muted-foreground"
          aria-hidden="true"
        />
        <Input
          type="search"
          aria-label="Search users"
          placeholder="Search by name or email"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          className="pl-11"
        />
      </div>

      {showJoin && staff.items.length > 0 ? (
        <div className="mb-6">
          <TeammateAccessNote />
        </div>
      ) : null}

      {staff.loading && staff.items.length === 0 ? (
        <div role="status" className="grid gap-3">
          <span className="sr-only">Loading users</span>
          {[0, 1, 2, 3].map((i) => (
            <Skeleton key={i} className="h-16 w-full rounded-2xl" />
          ))}
        </div>
      ) : staff.isError ? (
        <EmptyState
          icon={UsersIcon}
          title="Users could not be loaded"
          description={staff.error.message}
          action={<Button onClick={() => void staff.refetch()}>Try again</Button>}
        />
      ) : rows.length === 0 ? (
        <EmptyState
          icon={UsersIcon}
          title={staff.items.length === 0 ? 'No users yet' : 'No user matches'}
          {...(staff.items.length === 0
            ? { action: <TeammateAccessNote /> }
            : { description: 'Try another name or email address.' })}
        />
      ) : (
        <>
          <div className="hidden rounded-3xl border border-border bg-card shadow-card lg:block">
            <table className="w-full border-collapse text-sm">
              <caption className="sr-only">Users</caption>
              <thead>
                <tr className="border-b border-border bg-muted/40">
                  <th scope="col" className={th}>
                    Name
                  </th>
                  <th scope="col" className={th}>
                    Role
                  </th>
                  <th scope="col" className={th}>
                    Status
                  </th>
                  <th scope="col" className={th}>
                    Last sign-in
                  </th>
                  <th scope="col" className={`${th} text-right`}>
                    Actions
                  </th>
                </tr>
              </thead>
              <tbody>
                {rows.map((u) => {
                  const self = u.id === me?.id;
                  const disabled = u.disabledAt !== null;
                  return (
                    <tr key={u.id} className="border-b border-border last:border-0">
                      <th scope="row" className="px-4 py-4 text-left font-normal">
                        <p className="font-medium text-heading">
                          {u.name || u.email}
                          {self ? (
                            <span className="ml-2 text-xs text-muted-foreground">(you)</span>
                          ) : null}
                        </p>
                        <p className="mt-0.5 text-muted-foreground">{u.email}</p>
                        {u.jobTitle ? <p className="mt-0.5 text-sm">{u.jobTitle}</p> : null}
                      </th>
                      <td className="px-4 py-4">{assignedRoleLabel(u.roles)}</td>
                      <td className="px-4 py-4">
                        <Badge tone={disabled ? 'danger' : 'success'}>
                          {disabled ? 'Disabled' : 'Active'}
                        </Badge>
                      </td>
                      <td className="whitespace-nowrap px-4 py-4 text-muted-foreground">
                        {u.lastLoginAt ? <When ms={u.lastLoginAt} /> : 'Never'}
                      </td>
                      <td className="px-4 py-4">
                        <UserActions
                          user={u}
                          self={self}
                          disabled={disabled}
                          triggerKey={`table:${u.id}`}
                          returnKey={assignReturnKey.current}
                          returnRef={assignReturnRef}
                          onOpen={open}
                          onAssign={openAssign}
                        />
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          <ul className="grid gap-3 lg:hidden">
            {rows.map((u) => {
              const disabled = u.disabledAt !== null;
              return (
                <li key={u.id} className="grid gap-3 rounded-3xl border border-border bg-card p-4">
                  <div>
                    <p className="font-medium text-heading">
                      {u.name || u.email}
                      {u.id === me?.id ? (
                        <span className="ml-2 text-xs text-muted-foreground">(you)</span>
                      ) : null}
                    </p>
                    <p className="mt-0.5 text-muted-foreground">{u.email}</p>
                    {u.jobTitle ? <p className="mt-0.5 text-sm">{u.jobTitle}</p> : null}
                    <p className="mt-2 text-sm">{assignedRoleLabel(u.roles)}</p>
                    <p className="mt-1 text-sm text-muted-foreground">
                      {disabled ? 'Disabled' : 'Active'}
                      {' · '}
                      {u.lastLoginAt ? <When ms={u.lastLoginAt} /> : 'Never signed in'}
                    </p>
                  </div>
                  <UserActions
                    user={u}
                    self={u.id === me?.id}
                    disabled={disabled}
                    triggerKey={`card:${u.id}`}
                    returnKey={assignReturnKey.current}
                    returnRef={assignReturnRef}
                    onOpen={open}
                    onAssign={openAssign}
                  />
                </li>
              );
            })}
          </ul>
        </>
      )}

      <ConfirmDialog
        open={pending !== null}
        onOpenChange={(next) => !next && setPending(null)}
        title={copy?.title ?? ''}
        description={
          <>
            <p>{copy?.body}</p>
            {losesOwnAccess ? (
              <p className="font-medium text-warning-text">You will lose admin access.</p>
            ) : null}
          </>
        }
        confirmLabel={copy?.confirm ?? 'Confirm'}
        danger={copy?.danger ?? false}
        pending={patch.isPending}
        error={error}
        onConfirm={() => {
          if (!pending || !copy) return;
          const { user, change } = pending;
          patch.mutate(
            {
              id: user.id,
              ...(change.kind === 'role' ? { role: change.to } : { disabled: change.to }),
            },
            {
              onSuccess: () => {
                toast.success({ title: copy.done });
                // Changing your own role changes what the app shows you.
                if (user.id === me?.id) void client.invalidateQueries({ queryKey: ME_KEY });
                setPending(null);
              },
              // The server's reason (the last admin, your own account) is shown as it is.
              onError: (err) => setError(errorMessage(err)),
            },
          );
        }}
      />
      <AssignRolesDialog
        user={assign}
        returnRef={assignReturnRef}
        onClose={() => setAssign(null)}
      />
    </>
  );
}

function AssignRolesDialog({
  user,
  onClose,
  returnRef,
}: {
  user: StaffRow | null;
  onClose: () => void;
  returnRef: RefObject<HTMLButtonElement | null>;
}) {
  const catalog = useAccessRoles();
  const save = useSetUserRoles();
  const [selected, setSelected] = useState<string[] | null>(null);
  const [title, setTitle] = useState<string | null>(null);
  const [reason, setReason] = useState('');
  const [error, setError] = useState<string | null>(null);
  const chosen = selected ?? user?.roles?.map((role) => role.id) ?? [];
  const jobTitle = title ?? user?.jobTitle ?? '';

  return (
    <Dialog
      open={user !== null}
      onOpenChange={(next) => {
        if (!next) {
          setSelected(null);
          setTitle(null);
          setReason('');
          setError(null);
          onClose();
        }
      }}
    >
      <DialogContent
        onCloseAutoFocus={(event) => {
          // Controlled, with no trigger: closing otherwise leaves focus on the body.
          const trigger = returnRef.current;
          if (trigger === null) return;
          event.preventDefault();
          trigger.focus();
        }}
      >
        <DialogHeader>
          <DialogTitle>Roles for {user?.name || user?.email}</DialogTitle>
        </DialogHeader>
        <div>
          <Label htmlFor="user-job-title">Job title</Label>
          <Input
            id="user-job-title"
            value={jobTitle}
            onChange={(event) => setTitle(event.target.value)}
          />
        </div>
        <fieldset className="grid gap-2">
          <legend className="sr-only">Roles</legend>
          {(catalog.data ?? []).map((role) => (
            <label key={role.id} className="flex items-center gap-2 text-sm">
              <Checkbox
                checked={chosen.includes(role.id)}
                onCheckedChange={(checked) =>
                  setSelected(
                    checked ? [...chosen, role.id] : chosen.filter((id) => id !== role.id),
                  )
                }
              />
              {role.name}
            </label>
          ))}
        </fieldset>
        <label className="grid gap-1.5 text-sm font-medium">
          Reason
          <Input value={reason} onChange={(event) => setReason(event.target.value)} />
        </label>
        {error ? (
          <p role="alert" className="text-sm text-danger">
            {error}
          </p>
        ) : null}
        <DialogFooter>
          <Button
            disabled={reason.trim() === '' || user === null}
            loading={save.isPending}
            onClick={() => {
              if (!user) return;
              save.mutate(
                { id: user.id, roleIds: chosen, reason, jobTitle },
                {
                  onSuccess: () => {
                    toast.success({ title: 'Roles updated' });
                    setSelected(null);
                    setTitle(null);
                    setReason('');
                    onClose();
                  },
                  onError: (err) => setError(errorMessage(err)),
                },
              );
            }}
          >
            Save
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
