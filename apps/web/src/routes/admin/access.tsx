import { SECTIONS, sectionLabel, type Section } from '@vision/core';
import { useRef, useState } from 'react';
import { useSearchParams } from 'react-router';
import { PageHeader } from '@/components/shell/PageHeader';
import { ConfirmDialog } from '@/components/admin/ConfirmDialog';
import { ROW_DELETE_ATTR, useRowDeleteFocus } from '@/components/admin/list-focus';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { EmptyState } from '@/components/ui/empty-state';
import { Input } from '@/components/ui/input';
import { Skeleton } from '@/components/ui/skeleton';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { toast } from '@/components/ui/toast';
import {
  useAccessRoles,
  useCreateRole,
  useDecisions,
  useDeleteRole,
  useMapping,
  useResolveReview,
  useReviews,
  useSaveMapping,
  useUpdateRole,
  type MappingEntry,
  type ReviewRow,
} from '@/lib/access';
import { ApiError } from '@/lib/api';
import { formatUtcDateTime } from '@/lib/format';
import { errorMessage } from '@/lib/portal';
import { onScrollRegionKeyDown } from '@/lib/scroll-region';

/** Shown in the role editor. Win and loss is not granted: that page does not exist. */
const offeredSections = SECTIONS.filter((section) => section !== 'winloss');

function visibleSections(sections: readonly Section[]): Section[] {
  return sections.filter((section) => section !== 'winloss');
}

const TABS = [
  { value: 'mapping', label: 'Mapping' },
  { value: 'reviews', label: 'Review queue' },
  { value: 'decisions', label: 'Decisions' },
  { value: 'roles', label: 'Roles' },
] as const;

type TabValue = (typeof TABS)[number]['value'];
const isTab = (value: string | null): value is TabValue => TABS.some((tab) => tab.value === value);

const KINDS = ['location', 'team', 'powerbi'] as const;

/**
 * A team mapped to `all` is the director group. The save stores that from the
 * Director group field and drops the table row, so showing it as an entry
 * disagrees with the refusal.
 */
function isDirectorRow(row: MappingEntry): boolean {
  return row.kind === 'team' && row.region.trim() === 'all';
}

const DIRECTOR_ROW_MESSAGE =
  'A team that covers every region goes in Director group, not in the table.';

export default function AccessPage() {
  const [params, setParams] = useSearchParams();
  const tabParam = params.get('tab');
  const tab: TabValue = isTab(tabParam) ? tabParam : 'mapping';

  return (
    <>
      <PageHeader title="Access" />
      <Tabs
        value={tab}
        onValueChange={(next) => {
          const search = new URLSearchParams(params);
          if (next === 'mapping') search.delete('tab');
          else search.set('tab', next);
          setParams(search, { replace: true });
        }}
      >
        <div className="-mx-4 overflow-x-auto px-4 pb-1 sm:mx-0 sm:px-0">
          <TabsList aria-label="Access" className="max-w-full flex-wrap">
            {TABS.map((item) => (
              <TabsTrigger key={item.value} value={item.value}>
                {item.label}
              </TabsTrigger>
            ))}
          </TabsList>
        </div>
        <TabsContent value="mapping">
          <MappingTab />
        </TabsContent>
        <TabsContent value="reviews">
          <ReviewsTab />
        </TabsContent>
        <TabsContent value="decisions">
          <DecisionsTab />
        </TabsContent>
        <TabsContent value="roles">
          <RolesTab />
        </TabsContent>
      </Tabs>
    </>
  );
}

function MappingTab() {
  const mapping = useMapping();
  const save = useSaveMapping();
  const [directorGroup, setDirectorGroup] = useState<string | null>(null);
  const [entries, setEntries] = useState<MappingEntry[] | null>(null);
  const [reason, setReason] = useState('');
  const [error, setError] = useState<string | null>(null);
  const group = directorGroup ?? mapping.data?.directorGroup ?? '';
  // The saved director group comes back as a team/all row. Leave it in the field, not the table.
  const rows = entries ?? (mapping.data?.entries ?? []).filter((row) => !isDirectorRow(row));
  const directorRow = rows.some(isDirectorRow);
  const shownError = directorRow ? DIRECTOR_ROW_MESSAGE : error;

  return (
    <form
      className="grid max-w-3xl gap-4"
      onSubmit={(event) => {
        event.preventDefault();
        setError(null);
        if (directorRow) return;
        save.mutate(
          {
            directorGroup: group,
            entries: rows.filter((row) => row.value.trim() !== '' && row.region.trim() !== ''),
            reason,
          },
          {
            onSuccess: (saved) => {
              setDirectorGroup(null);
              setEntries(null);
              setReason('');
              toast.success({ title: `Mapping ${saved.version}` });
            },
            onError: (err) => setError(errorMessage(err)),
          },
        );
      }}
    >
      <p className="text-sm text-muted-foreground tabular-nums">
        Version {mapping.data?.version ?? 0}
      </p>
      <label className="grid gap-1.5 text-sm font-medium">
        Director group
        <Input
          value={group}
          onChange={(event) => setDirectorGroup(event.target.value)}
          autoComplete="off"
        />
      </label>
      <div className="overflow-x-auto rounded-3xl border border-border bg-card">
        <table className="w-full border-collapse text-sm">
          <caption className="sr-only">Region mapping</caption>
          <thead>
            <tr className="border-b border-border text-left">
              <th className="px-4 py-3 font-medium">Signal</th>
              <th className="px-4 py-3 font-medium">Value</th>
              <th className="px-4 py-3 font-medium">Region</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row, index) => (
              <tr key={`${row.kind}-${index}`} className="border-b border-border last:border-0">
                <td className="px-4 py-3">
                  <select
                    aria-label={`Signal ${index + 1}`}
                    className="h-11 rounded-full border border-input bg-card px-4"
                    value={row.kind}
                    onChange={(event) => {
                      const next = [...rows];
                      const kind = event.target.value;
                      if (kind === 'location' || kind === 'team' || kind === 'powerbi') {
                        next[index] = { ...row, kind };
                        setEntries(next);
                      }
                    }}
                  >
                    {KINDS.map((kind) => (
                      <option key={kind} value={kind}>
                        {kind}
                      </option>
                    ))}
                  </select>
                </td>
                <td className="px-4 py-3">
                  <Input
                    aria-label={`Value ${index + 1}`}
                    value={row.value}
                    onChange={(event) => {
                      const next = [...rows];
                      next[index] = { ...row, value: event.target.value };
                      setEntries(next);
                    }}
                  />
                </td>
                <td className="px-4 py-3">
                  <Input
                    aria-label={`Region ${index + 1}`}
                    value={row.region}
                    onChange={(event) => {
                      const next = [...rows];
                      next[index] = { ...row, region: event.target.value };
                      setEntries(next);
                    }}
                  />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="flex flex-wrap gap-3">
        <Button
          type="button"
          variant="secondary"
          onClick={() => setEntries([...rows, { kind: 'location', value: '', region: '' }])}
        >
          Add row
        </Button>
      </div>
      <label className="grid gap-1.5 text-sm font-medium">
        Reason
        <Input value={reason} onChange={(event) => setReason(event.target.value)} required />
      </label>
      {shownError ? (
        <p role="alert" className="text-sm text-danger">
          {shownError}
        </p>
      ) : null}
      <Button
        type="submit"
        className="w-fit"
        loading={save.isPending}
        disabled={reason.trim() === '' || directorRow}
      >
        Save mapping
      </Button>
    </form>
  );
}

function ReviewsTab() {
  const reviews = useReviews();
  const items = reviews.data ?? [];

  return (
    <div className="grid gap-4">
      {items.length === 0 ? <p className="text-sm">No open reviews</p> : null}
      <ul className="grid gap-3">
        {items.map((review) => (
          <ReviewCard key={review.id} review={review} />
        ))}
      </ul>
    </div>
  );
}

/** One form per open review. A shared form would copy a reason onto every other card. */
function ReviewCard({ review }: { review: ReviewRow }) {
  const resolve = useResolveReview();
  const [reason, setReason] = useState('');
  const [regions, setRegions] = useState('');
  const [days, setDays] = useState('30');
  const [error, setError] = useState<string | null>(null);

  return (
    <li className="rounded-3xl border border-border bg-card p-4">
      <p className="font-medium">{review.reason}</p>
      <p className="mt-1 text-sm text-muted-foreground">{review.userId}</p>
      <form
        className="mt-4 grid gap-3 sm:grid-cols-2"
        onSubmit={(event) => {
          event.preventDefault();
          setError(null);
          const exceptionRegions = regions
            .split(',')
            .map((region) => region.trim())
            .filter((region) => region !== '');
          resolve.mutate(
            {
              id: review.id,
              reason,
              ...(exceptionRegions.length > 0
                ? { exceptionRegions, exceptionDays: Number(days) }
                : {}),
            },
            {
              onSuccess: () => {
                setReason('');
                toast.success({ title: 'Review resolved' });
              },
              onError: (err) => setError(errorMessage(err)),
            },
          );
        }}
      >
        <label className="grid gap-1.5 text-sm font-medium sm:col-span-2">
          Reason
          <Input value={reason} onChange={(event) => setReason(event.target.value)} required />
        </label>
        <label className="grid gap-1.5 text-sm font-medium">
          Exception regions
          <Input value={regions} onChange={(event) => setRegions(event.target.value)} />
        </label>
        <label className="grid gap-1.5 text-sm font-medium">
          Days
          <Input
            inputMode="numeric"
            value={days}
            onChange={(event) => setDays(event.target.value)}
          />
        </label>
        <Button type="submit" className="w-fit" loading={resolve.isPending}>
          Resolve
        </Button>
      </form>
      {error ? (
        <p role="alert" className="mt-3 text-sm text-danger">
          {error}
        </p>
      ) : null}
    </li>
  );
}

function DecisionsTab() {
  const [userId, setUserId] = useState('');
  const [query, setQuery] = useState('');
  const decisions = useDecisions(query);

  return (
    <div className="grid gap-4">
      <form
        className="flex flex-wrap items-end gap-3"
        onSubmit={(event) => {
          event.preventDefault();
          setQuery(userId.trim());
        }}
      >
        <label className="grid gap-1.5 text-sm font-medium">
          User
          <Input value={userId} onChange={(event) => setUserId(event.target.value)} />
        </label>
        <Button type="submit" variant="secondary">
          Show
        </Button>
      </form>
      <div
        role="region"
        aria-label="Scope decisions"
        tabIndex={0}
        onKeyDown={onScrollRegionKeyDown}
        className="overflow-x-auto rounded-3xl border border-border bg-card"
      >
        <table className="w-full min-w-[40rem] border-collapse text-sm">
          <caption className="sr-only">Scope decisions</caption>
          <thead>
            <tr className="border-b border-border text-left">
              <th className="px-4 py-3 font-medium">When</th>
              <th className="px-4 py-3 font-medium">Version</th>
              <th className="px-4 py-3 font-medium">Reason</th>
            </tr>
          </thead>
          <tbody>
            {(decisions.data ?? []).map((row) => (
              <tr key={row.id} className="border-b border-border last:border-0">
                <td className="px-4 py-3 tabular-nums">
                  <time dateTime={new Date(row.computedAt).toISOString()}>
                    {formatUtcDateTime(row.computedAt)}
                  </time>
                </td>
                <td className="px-4 py-3 tabular-nums">{row.mappingVersion}</td>
                <td className="px-4 py-3">{row.reason ?? ''}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function RolesTab() {
  const roles = useAccessRoles();
  const create = useCreateRole();
  const update = useUpdateRole();
  const remove = useDeleteRole();
  const [name, setName] = useState('');
  const [reason, setReason] = useState('');
  const [editing, setEditing] = useState<string | null>(null);
  const [sections, setSections] = useState<Section[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [deleting, setDeleting] = useState<{ id: string; name: string } | null>(null);
  const [deleteReason, setDeleteReason] = useState('');
  const addRef = useRef<HTMLButtonElement>(null);
  const listRef = useRef<HTMLUListElement>(null);
  const rowFocus = useRowDeleteFocus();

  return (
    <div className="grid gap-6">
      <form
        className="grid max-w-lg gap-3"
        onSubmit={(event) => {
          event.preventDefault();
          setError(null);
          create.mutate(
            { name, reason },
            {
              onSuccess: () => {
                setName('');
                setReason('');
                toast.success({ title: name });
              },
              onError: (err) => setError(errorMessage(err)),
            },
          );
        }}
      >
        <label className="grid gap-1.5 text-sm font-medium">
          Name
          <Input value={name} onChange={(event) => setName(event.target.value)} required />
        </label>
        <label className="grid gap-1.5 text-sm font-medium">
          Reason
          <Input value={reason} onChange={(event) => setReason(event.target.value)} required />
        </label>
        <Button ref={addRef} type="submit" className="w-fit" loading={create.isPending}>
          Create role
        </Button>
      </form>
      {roles.isPending ? (
        <div role="status" className="grid gap-3">
          <span className="sr-only">Loading roles</span>
          <Skeleton className="h-20 w-full rounded-3xl" />
        </div>
      ) : roles.isError ? (
        <EmptyState
          title={
            roles.error instanceof ApiError && roles.error.status === 403
              ? 'You do not have access to roles'
              : roles.error instanceof ApiError && roles.error.code === 'network'
                ? 'You are offline'
                : 'Roles could not be loaded'
          }
          description="Check your connection, then try again."
          action={<Button onClick={() => void roles.refetch()}>Try again</Button>}
        />
      ) : (roles.data ?? []).length === 0 ? (
        <EmptyState title="No roles" description="Create a role to grant sections." />
      ) : (
        <ul ref={listRef} className="grid gap-3">
          {(roles.data ?? []).map((role) => (
            <li key={role.id} className="rounded-3xl border border-border bg-card p-4">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <p className="font-medium">{role.name}</p>
                  <p className="mt-1 text-sm text-muted-foreground">
                    {visibleSections(role.sections).map(sectionLabel).join(', ')}
                  </p>
                </div>
                <div className="flex gap-2">
                  <Button
                    type="button"
                    variant="secondary"
                    size="sm"
                    onClick={() => {
                      setEditing(role.id);
                      setSections(visibleSections(role.sections));
                      setReason('');
                    }}
                  >
                    Sections
                  </Button>
                  {role.system ? null : (
                    <Button
                      type="button"
                      variant="secondary"
                      size="sm"
                      {...{ [ROW_DELETE_ATTR]: '' }}
                      onClick={(event) => {
                        rowFocus.remember(event.currentTarget);
                        setDeleting({ id: role.id, name: role.name });
                        setDeleteReason('');
                      }}
                    >
                      Delete
                    </Button>
                  )}
                </div>
              </div>
              {editing === role.id ? (
                <form
                  className="mt-4 grid gap-3"
                  onSubmit={(event) => {
                    event.preventDefault();
                    update.mutate(
                      {
                        id: role.id,
                        sections: sections.filter((section) => section !== 'winloss'),
                        reason,
                      },
                      {
                        onSuccess: () => {
                          setEditing(null);
                          setReason('');
                          toast.success({ title: 'Sections updated' });
                        },
                        onError: (err) =>
                          setError(
                            err instanceof ApiError && err.status === 403
                              ? 'You do not have access to do that.'
                              : errorMessage(err),
                          ),
                      },
                    );
                  }}
                >
                  <fieldset className="grid gap-2 sm:grid-cols-2">
                    <legend className="sr-only">Sections</legend>
                    {offeredSections.map((section) => (
                      <label key={section} className="flex items-center gap-2 text-sm">
                        <Checkbox
                          checked={sections.includes(section)}
                          onCheckedChange={(checked) =>
                            setSections((current) =>
                              checked
                                ? [...current, section]
                                : current.filter((item) => item !== section),
                            )
                          }
                        />
                        {sectionLabel(section)}
                      </label>
                    ))}
                  </fieldset>
                  <label className="grid gap-1.5 text-sm font-medium">
                    Reason
                    <Input
                      value={reason}
                      onChange={(event) => setReason(event.target.value)}
                      required
                    />
                  </label>
                  <Button type="submit" className="w-fit" loading={update.isPending}>
                    Save sections
                  </Button>
                </form>
              ) : null}
            </li>
          ))}
        </ul>
      )}
      <ConfirmDialog
        open={deleting !== null}
        onOpenChange={(next) => {
          if (!next) setDeleting(null);
        }}
        title={`Delete ${deleting?.name ?? 'role'}`}
        description={
          <label className="grid gap-1.5 text-sm font-medium text-foreground">
            Reason
            <Input value={deleteReason} onChange={(event) => setDeleteReason(event.target.value)} />
          </label>
        }
        confirmLabel="Delete"
        danger
        pending={remove.isPending}
        error={error}
        onCloseAutoFocus={rowFocus.onCloseAutoFocus}
        onConfirm={() => {
          if (!deleting || deleteReason.trim() === '') return;
          remove.mutate(
            { id: deleting.id, reason: deleteReason },
            {
              onSuccess: () => {
                rowFocus.arm(listRef.current, [addRef.current]);
                setDeleting(null);
              },
              onError: (err) => setError(errorMessage(err)),
            },
          );
        }}
      />
      {error && deleting === null ? (
        <p role="alert" className="text-sm text-danger">
          {error}
        </p>
      ) : null}
    </div>
  );
}
