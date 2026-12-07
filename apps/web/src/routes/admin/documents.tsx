import {
  Ban,
  ChevronDown,
  ChevronRight,
  Download,
  Files,
  HardDrive,
  Search,
  Sparkles,
  Trash2,
} from 'lucide-react';
import { useMemo, useState } from 'react';
import { Link, useSearchParams } from 'react-router';
import { ConfirmDialog } from '@/components/admin/ConfirmDialog';
import { DocumentSafetyBadge } from '@/components/documents/DocumentFileCard';
import { PageHeader } from '@/components/shell/PageHeader';
import { Button } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/empty-state';
import { Input, Label } from '@/components/ui/input';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { Skeleton } from '@/components/ui/skeleton';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { toast } from '@/components/ui/toast';
import { cn } from '@/lib/cn';
import {
  useAdminDocuments,
  useDeleteDocument,
  usePurgeDocuments,
  useRevokeDocument,
  type AdminDocumentFilter,
  type AdminDocumentItem,
  type AdminDocumentSort,
  type AdminDocumentStatus,
  type DocumentFileEntry,
} from '@/lib/documents';
import { formatBytes, formatDate, formatNumber } from '@/lib/format';
import { errorMessage, useStaff } from '@/lib/portal';

const ANYONE = 'anyone';

const STATUS_TABS: readonly { value: AdminDocumentFilter; label: string }[] = [
  { value: 'all', label: 'All' },
  { value: 'active', label: 'Active' },
  { value: 'reclaimable', label: 'Reclaimable' },
  { value: 'expired', label: 'Expired' },
  { value: 'revoked', label: 'Revoked' },
  { value: 'uploading', label: 'Uploading' },
];

const SORT_OPTIONS: readonly { value: AdminDocumentSort; label: string }[] = [
  { value: 'size_desc', label: 'Largest first' },
  { value: 'newest', label: 'Newest first' },
  { value: 'oldest', label: 'Oldest first' },
  { value: 'size_asc', label: 'Smallest first' },
];

const CATEGORY_COLORS: Readonly<Record<string, string>> = {
  installer: 'bg-rose-500',
  video: 'bg-violet-500',
  document: 'bg-sky-500',
  archive: 'bg-amber-500',
  image: 'bg-emerald-500',
  audio: 'bg-cyan-500',
  code: 'bg-indigo-500',
  file: 'bg-slate-400',
};

function isFilter(value: string | null): value is AdminDocumentFilter {
  return STATUS_TABS.some((tab) => tab.value === value);
}

function isSort(value: string | null): value is AdminDocumentSort {
  return SORT_OPTIONS.some((opt) => opt.value === value);
}

function StatusPill({ status }: { status: AdminDocumentStatus }) {
  const tone =
    status === 'active'
      ? 'bg-success-soft text-success-text'
      : status === 'uploading'
        ? 'bg-warning-soft text-warning-text'
        : 'bg-muted text-muted-foreground';
  const label =
    status === 'active'
      ? 'Active'
      : status === 'expired'
        ? 'Expired'
        : status === 'revoked'
          ? 'Revoked'
          : 'Uploading';
  return (
    <span
      className={cn(
        'inline-flex items-center rounded-full px-2.5 py-0.5 text-xs font-medium',
        tone,
      )}
    >
      {label}
    </span>
  );
}

function RevokeRowButton({ item }: { item: AdminDocumentItem }) {
  const [open, setOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const revoke = useRevokeDocument(item.id);
  return (
    <>
      <Button
        variant="secondary"
        size="sm"
        aria-label={`Revoke ${item.title}`}
        onClick={() => {
          setError(null);
          setOpen(true);
        }}
      >
        <Ban className="size-3.5" aria-hidden="true" />
        Revoke
      </Button>
      <ConfirmDialog
        open={open}
        onOpenChange={setOpen}
        title="Revoke this document link?"
        description={
          <p>
            “{item.title}” ({item.fileCount} {item.fileCount === 1 ? 'file' : 'files'},{' '}
            {formatBytes(item.totalSize)}) will stop downloading immediately. Storage stays until
            deleted.
          </p>
        }
        confirmLabel="Revoke link"
        cancelLabel="Keep link"
        danger
        pending={revoke.isPending}
        error={error}
        onConfirm={() =>
          revoke.mutate(undefined, {
            onSuccess: () => {
              toast.success({ title: 'Document link revoked' });
              setOpen(false);
            },
            onError: (err) => setError(errorMessage(err)),
          })
        }
      />
    </>
  );
}

function DeleteItemButton({
  id,
  label,
  title,
  fileCount,
  bytes,
  scope = 'bundle',
  onDeleted,
}: {
  id: string;
  label: string;
  title: string;
  fileCount: number;
  bytes: number;
  scope?: 'bundle' | 'file';
  onDeleted?: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const del = useDeleteDocument();
  return (
    <>
      <Button
        variant="secondary"
        size="sm"
        className="text-danger hover:border-danger"
        aria-label={label}
        onClick={() => {
          setError(null);
          setOpen(true);
        }}
      >
        <Trash2 className="size-3.5" aria-hidden="true" />
        Delete
      </Button>
      <ConfirmDialog
        open={open}
        onOpenChange={setOpen}
        title={scope === 'file' ? 'Delete this file permanently?' : 'Delete document permanently?'}
        description={
          <>
            <p>
              Permanently removes <strong>{title}</strong> (
              {scope === 'file'
                ? formatBytes(bytes)
                : `${fileCount} ${fileCount === 1 ? 'file' : 'files'} · ${formatBytes(bytes)}`}
              ) from R2 storage and frees {formatBytes(bytes)}.
            </p>
            <p>
              {scope === 'file'
                ? 'Other files in this bundle will stay available on the share link.'
                : 'The share link stops working permanently. This cannot be undone.'}
            </p>
          </>
        }
        confirmLabel={`Delete and free ${formatBytes(bytes)}`}
        cancelLabel="Cancel"
        danger
        pending={del.isPending}
        error={error}
        onConfirm={() =>
          del.mutate(
            { id, scope },
            {
              onSuccess: (res) => {
                toast.success({
                  title: `Deleted ${res.deletedFiles} ${res.deletedFiles === 1 ? 'file' : 'files'}`,
                  description: `Freed ${formatBytes(res.freedBytes)} of storage.`,
                });
                setOpen(false);
                onDeleted?.();
              },
              onError: (err) => setError(errorMessage(err)),
            },
          )
        }
      />
    </>
  );
}

function BundleFileSubRow({
  file,
  documentReady,
  onDeleted,
}: {
  file: DocumentFileEntry;
  documentReady: boolean;
  onDeleted: () => void;
}) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-border/70 bg-background/70 px-4 py-2.5 text-sm">
      <div className="flex min-w-0 items-center gap-2.5">
        {file.fileType?.extension ? (
          <span className="rounded-md bg-muted px-1.5 py-0.5 font-mono text-[11px] font-medium uppercase text-foreground">
            {file.fileType.extension}
          </span>
        ) : null}
        <span className="truncate font-medium text-heading">{file.filename}</span>
        <span className="shrink-0 tabular-nums text-muted-foreground">
          {formatBytes(file.size)}
        </span>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        {file.safety ? <DocumentSafetyBadge safety={file.safety} /> : null}
        {documentReady ? (
          <Button variant="ghost" size="sm" asChild>
            <a href={`/api/documents/${encodeURIComponent(file.id)}/file`}>
              <Download className="size-3.5" aria-hidden="true" />
              Download
            </a>
          </Button>
        ) : null}
        <DeleteItemButton
          id={file.id}
          label={`Delete file ${file.filename}`}
          title={file.filename}
          fileCount={1}
          bytes={file.size}
          scope="file"
          onDeleted={onDeleted}
        />
      </div>
    </div>
  );
}

/** Admin Documents & Storage console: inspect R2 usage across all users, reclaim expired/revoked space, and permanently delete files or bundles. */
export default function AdminDocumentsPage() {
  const [params, setParams] = useSearchParams();
  const statusParam = params.get('status');
  const status: AdminDocumentFilter = isFilter(statusParam) ? statusParam : 'all';
  const sortParam = params.get('sort');
  const sort: AdminDocumentSort = isSort(sortParam) ? sortParam : 'size_desc';
  const creator = params.get('creator') ?? '';
  const [searchText, setSearchText] = useState(params.get('q') ?? '');
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [expandedIds, setExpandedIds] = useState<Record<string, boolean>>({});
  const [confirmReclaim, setConfirmReclaim] = useState(false);
  const [confirmBulkDelete, setConfirmBulkDelete] = useState(false);
  const [purgeError, setPurgeError] = useState<string | null>(null);

  const staff = useStaff();
  const query = useAdminDocuments({
    status,
    sort,
    ...(creator ? { creator } : {}),
    ...(searchText.trim() ? { q: searchText.trim() } : {}),
  });
  const purge = usePurgeDocuments();

  const items = useMemo(() => query.data?.items ?? [], [query.data?.items]);
  const summary = query.data?.summary;

  const visibleIdSet = useMemo(() => new Set(items.map((item) => item.id)), [items]);
  const activeSelection = useMemo(
    () => selectedIds.filter((id) => visibleIdSet.has(id)),
    [selectedIds, visibleIdSet],
  );
  const selectedSet = useMemo(() => new Set(activeSelection), [activeSelection]);
  const selectedStats = useMemo(() => {
    let files = 0;
    let bytes = 0;
    for (const item of items) {
      if (selectedSet.has(item.id)) {
        files += item.fileCount;
        bytes += item.totalSize;
      }
    }
    return { shares: activeSelection.length, files, bytes };
  }, [items, selectedSet, activeSelection.length]);

  const maxItemBytes = useMemo(
    () => items.reduce((max, item) => Math.max(max, item.totalSize), 0),
    [items],
  );

  const updateParams = (next: {
    status?: AdminDocumentFilter;
    sort?: AdminDocumentSort;
    creator?: string;
  }) => {
    const nextParams = new URLSearchParams(params);
    const s = next.status ?? status;
    const o = next.sort ?? sort;
    const c = next.creator ?? creator;
    if (s === 'all') nextParams.delete('status');
    else nextParams.set('status', s);
    if (o === 'size_desc') nextParams.delete('sort');
    else nextParams.set('sort', o);
    if (c) nextParams.set('creator', c);
    else nextParams.delete('creator');
    setParams(nextParams, { replace: true });
    setSelectedIds([]);
  };

  const toggleSelect = (id: string) => {
    setSelectedIds((prev) =>
      prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id],
    );
  };

  const toggleSelectAll = () => {
    if (activeSelection.length === items.length && items.length > 0) {
      setSelectedIds([]);
    } else {
      setSelectedIds(items.map((item) => item.id));
    }
  };

  return (
    <>
      <PageHeader
        title="Documents & storage"
        description="Manage shared files across the workspace, monitor storage usage, and permanently delete files to free space."
        actions={
          summary && summary.reclaimableCount > 0 ? (
            <Button
              variant="secondary"
              className="text-danger hover:border-danger"
              onClick={() => {
                setPurgeError(null);
                setConfirmReclaim(true);
              }}
            >
              <Sparkles className="size-4" aria-hidden="true" />
              Reclaim {formatBytes(summary.reclaimableBytes)}
            </Button>
          ) : null
        }
      />

      {/* Storage summary strip */}
      <section
        aria-label="Storage overview"
        className="mb-8 grid gap-4 sm:grid-cols-2 xl:grid-cols-4"
      >
        <div className="grid gap-2 rounded-3xl border border-border bg-card p-5 shadow-card">
          <span className="flex items-center gap-2 text-xs font-medium uppercase tracking-wide text-muted-foreground">
            <HardDrive className="size-3.5" aria-hidden="true" />
            Total storage
          </span>
          {summary ? (
            <>
              <span className="text-3xl font-bold tabular-nums text-heading">
                {formatBytes(summary.totalBytes)}
              </span>
              <span className="text-xs text-muted-foreground tabular-nums">
                {formatNumber(summary.totalFiles)} {summary.totalFiles === 1 ? 'file' : 'files'} ·{' '}
                {formatNumber(summary.totalShares)} {summary.totalShares === 1 ? 'share' : 'shares'}
              </span>
            </>
          ) : (
            <Skeleton className="h-12 w-28" />
          )}
        </div>

        <div className="grid gap-2 rounded-3xl border border-border bg-card p-5 shadow-card">
          <span className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
            Active links
          </span>
          {summary ? (
            <>
              <span className="text-3xl font-bold tabular-nums text-heading">
                {formatBytes(summary.activeBytes)}
              </span>
              <span className="text-xs text-muted-foreground tabular-nums">
                {formatNumber(summary.activeCount)} active
              </span>
            </>
          ) : (
            <Skeleton className="h-12 w-28" />
          )}
        </div>

        <div className="grid gap-2 rounded-3xl border border-border bg-card p-5 shadow-card">
          <span className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
            Reclaimable space
          </span>
          {summary ? (
            <>
              <span
                className={cn(
                  'text-3xl font-bold tabular-nums',
                  summary.reclaimableBytes > 0 ? 'text-warning-text' : 'text-heading',
                )}
              >
                {formatBytes(summary.reclaimableBytes)}
              </span>
              <span className="text-xs text-muted-foreground tabular-nums">
                {formatNumber(summary.expiredCount)} expired · {formatNumber(summary.revokedCount)}{' '}
                revoked
                {summary.uploadingCount > 0 ? ` · ${summary.uploadingCount} uploading` : ''}
              </span>
            </>
          ) : (
            <Skeleton className="h-12 w-28" />
          )}
        </div>

        <div className="grid gap-2.5 rounded-3xl border border-border bg-card p-5 shadow-card">
          <span className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
            Storage by type
          </span>
          {summary ? (
            summary.byCategory.length === 0 ? (
              <span className="text-sm text-muted-foreground">No files stored yet.</span>
            ) : (
              <>
                <div className="flex h-2.5 w-full overflow-hidden rounded-full bg-muted">
                  {summary.byCategory.map((cat) => {
                    const pct =
                      summary.totalBytes > 0
                        ? Math.max(2, (cat.bytes / summary.totalBytes) * 100)
                        : 0;
                    return (
                      <div
                        key={cat.category}
                        className={CATEGORY_COLORS[cat.category] ?? 'bg-slate-400'}
                        style={{ width: `${pct}%` }}
                        title={`${cat.label}: ${formatBytes(cat.bytes)}`}
                      />
                    );
                  })}
                </div>
                <ul className="grid gap-1 text-xs text-muted-foreground">
                  {summary.byCategory.slice(0, 3).map((cat) => (
                    <li key={cat.category} className="flex items-center justify-between gap-2">
                      <span className="flex min-w-0 items-center gap-1.5">
                        <span
                          className={cn(
                            'size-2 shrink-0 rounded-full',
                            CATEGORY_COLORS[cat.category] ?? 'bg-slate-400',
                          )}
                          aria-hidden="true"
                        />
                        <span className="truncate">{cat.label}</span>
                      </span>
                      <span className="shrink-0 font-medium tabular-nums text-foreground">
                        {formatBytes(cat.bytes)}
                      </span>
                    </li>
                  ))}
                </ul>
              </>
            )
          ) : (
            <Skeleton className="h-12 w-full" />
          )}
        </div>
      </section>

      {/* Filter, search, sort & bulk controls */}
      <Tabs value={status} onValueChange={(v) => isFilter(v) && updateParams({ status: v })}>
        <div className="mb-5 flex flex-col gap-4 lg:flex-row lg:items-end lg:justify-between">
          <TabsList aria-label="Filter documents by status" className="self-start">
            {STATUS_TABS.map((tab) => (
              <TabsTrigger key={tab.value} value={tab.value}>
                {tab.label}
              </TabsTrigger>
            ))}
          </TabsList>

          <div className="grid gap-3 sm:grid-cols-3">
            <div>
              <Label htmlFor="admin-doc-search">Search</Label>
              <div className="relative mt-1">
                <Search
                  className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground"
                  aria-hidden="true"
                />
                <Input
                  id="admin-doc-search"
                  value={searchText}
                  placeholder="Title, file, or owner…"
                  className="pl-9"
                  onChange={(event) => setSearchText(event.target.value)}
                />
              </div>
            </div>
            <div>
              <Label htmlFor="admin-doc-creator">Owner</Label>
              <Select
                value={creator || ANYONE}
                onValueChange={(v) => updateParams({ creator: v === ANYONE ? '' : v })}
              >
                <SelectTrigger id="admin-doc-creator" className="mt-1">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value={ANYONE}>Anyone</SelectItem>
                  {staff.items.map((u) => (
                    <SelectItem key={u.id} value={u.id}>
                      {u.name || u.email}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div>
              <Label htmlFor="admin-doc-sort">Sort by</Label>
              <Select value={sort} onValueChange={(v) => isSort(v) && updateParams({ sort: v })}>
                <SelectTrigger id="admin-doc-sort" className="mt-1">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {SORT_OPTIONS.map((opt) => (
                    <SelectItem key={opt.value} value={opt.value}>
                      {opt.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          </div>
        </div>

        {/* Bulk selection bar */}
        {activeSelection.length > 0 ? (
          <div className="mb-4 flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-danger/30 bg-danger-soft/50 px-4 py-3 text-sm">
            <span className="font-medium text-heading tabular-nums">
              {selectedStats.shares} selected ({selectedStats.files}{' '}
              {selectedStats.files === 1 ? 'file' : 'files'} · {formatBytes(selectedStats.bytes)})
            </span>
            <div className="flex flex-wrap items-center gap-2">
              <Button variant="ghost" size="sm" onClick={() => setSelectedIds([])}>
                Clear
              </Button>
              <Button
                variant="secondary"
                size="sm"
                className="text-danger hover:border-danger"
                onClick={() => {
                  setPurgeError(null);
                  setConfirmBulkDelete(true);
                }}
              >
                <Trash2 className="size-3.5" aria-hidden="true" />
                Delete selected ({formatBytes(selectedStats.bytes)})
              </Button>
            </div>
          </div>
        ) : null}

        <TabsContent
          value={status}
          className={cn(
            'mt-0',
            query.isFetching && !query.isPending && 'opacity-70 transition-opacity',
          )}
        >
          {query.isPending ? (
            <div role="status" className="grid gap-3">
              <span className="sr-only">Loading documents</span>
              {[0, 1, 2].map((i) => (
                <Skeleton key={i} className="h-24 w-full rounded-3xl" />
              ))}
            </div>
          ) : query.isError ? (
            <EmptyState
              icon={Files}
              title="Could not load documents"
              description={query.error.message}
              action={<Button onClick={() => void query.refetch()}>Try again</Button>}
            />
          ) : items.length === 0 ? (
            <EmptyState
              icon={Files}
              title={
                status === 'reclaimable'
                  ? 'No reclaimable storage'
                  : searchText || creator
                    ? 'No matching documents'
                    : 'No documents stored'
              }
              description={
                status === 'reclaimable'
                  ? 'All stored documents are currently active.'
                  : 'Uploaded documents and bundles across the workspace appear here.'
              }
            />
          ) : (
            <div className="grid gap-3">
              <div className="flex items-center justify-between px-2 text-xs text-muted-foreground">
                <label className="inline-flex cursor-pointer items-center gap-2 font-medium">
                  <input
                    type="checkbox"
                    checked={activeSelection.length === items.length && items.length > 0}
                    onChange={toggleSelectAll}
                  />
                  <span>Select all ({items.length})</span>
                </label>
                <span>
                  Sorted by {SORT_OPTIONS.find((o) => o.value === sort)?.label.toLowerCase()}
                </span>
              </div>

              {items.map((item) => {
                const isBundle = item.fileCount > 1;
                const expanded = expandedIds[item.id] === true;
                const sizeSharePct =
                  maxItemBytes > 0
                    ? Math.max(4, Math.round((item.totalSize / maxItemBytes) * 100))
                    : 0;
                return (
                  <article
                    key={item.id}
                    className="grid gap-3 rounded-3xl border border-border bg-card p-5 shadow-card"
                  >
                    <div className="flex flex-col gap-4 lg:flex-row lg:items-center lg:justify-between">
                      <div className="flex min-w-0 items-start gap-3">
                        <input
                          type="checkbox"
                          className="mt-1.5"
                          aria-label={`Select ${item.title}`}
                          checked={selectedSet.has(item.id)}
                          onChange={() => toggleSelect(item.id)}
                        />
                        <div className="min-w-0 flex-1">
                          <div className="flex flex-wrap items-center gap-2">
                            <Link
                              to={`/documents/${item.id}`}
                              className="truncate text-base font-medium text-heading hover:underline"
                            >
                              {item.title}
                            </Link>
                            <StatusPill status={item.status} />
                            <DocumentSafetyBadge safety={item.safety} />
                          </div>
                          <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
                            {isBundle ? (
                              <span className="rounded-md bg-muted px-1.5 py-0.5 font-medium text-foreground">
                                {item.fileCount} files
                              </span>
                            ) : item.fileType.extension ? (
                              <span className="rounded-md bg-muted px-1.5 py-0.5 font-mono text-[11px] font-medium uppercase text-foreground">
                                {item.fileType.extension}
                              </span>
                            ) : null}
                            <span className="truncate">
                              {isBundle
                                ? item.files
                                    .slice(0, 2)
                                    .map((f) => f.filename)
                                    .join(', ') +
                                  (item.files.length > 2 ? ` +${item.files.length - 2}` : '')
                                : item.filename}
                            </span>
                            <span aria-hidden="true">·</span>
                            <span>{item.owner.name || item.owner.email}</span>
                            <span aria-hidden="true">·</span>
                            <span>
                              {item.accessMode === 'public' ? 'Public' : 'Email required'}
                            </span>
                            {item.viewerCount > 0 ? (
                              <>
                                <span aria-hidden="true">·</span>
                                <span>
                                  {item.viewerCount} {item.viewerCount === 1 ? 'viewer' : 'viewers'}
                                </span>
                              </>
                            ) : null}
                            <span aria-hidden="true">·</span>
                            <span>{formatDate(item.createdAt)}</span>
                          </div>
                        </div>
                      </div>

                      <div className="flex flex-wrap items-center justify-between gap-4 lg:shrink-0 lg:justify-end">
                        <div className="grid min-w-28 gap-1 text-right">
                          <span
                            className="text-base font-semibold tabular-nums text-heading"
                            title={`${item.totalSize.toLocaleString()} bytes`}
                          >
                            {formatBytes(item.totalSize)}
                          </span>
                          <div className="h-1.5 w-28 overflow-hidden rounded-full bg-muted">
                            <div
                              className="h-full rounded-full bg-primary/70"
                              style={{ width: `${sizeSharePct}%` }}
                            />
                          </div>
                        </div>

                        <div className="flex flex-wrap items-center gap-2">
                          {isBundle ? (
                            <Button
                              variant="ghost"
                              size="sm"
                              aria-expanded={expanded}
                              onClick={() =>
                                setExpandedIds((prev) => ({ ...prev, [item.id]: !prev[item.id] }))
                              }
                            >
                              {expanded ? (
                                <ChevronDown className="size-4" aria-hidden="true" />
                              ) : (
                                <ChevronRight className="size-4" aria-hidden="true" />
                              )}
                              Files
                            </Button>
                          ) : null}
                          {item.status === 'active' ? <RevokeRowButton item={item} /> : null}
                          <DeleteItemButton
                            id={item.id}
                            label={`Delete ${item.title}`}
                            title={item.title}
                            fileCount={item.fileCount}
                            bytes={item.totalSize}
                            onDeleted={() =>
                              setSelectedIds((prev) => prev.filter((id) => id !== item.id))
                            }
                          />
                        </div>
                      </div>
                    </div>

                    {isBundle && expanded ? (
                      <div className="grid gap-2 border-t border-border/70 pt-3">
                        {item.files.map((file) => (
                          <BundleFileSubRow
                            key={file.id}
                            file={file}
                            documentReady={item.documentStatus === 'ready'}
                            onDeleted={() =>
                              setSelectedIds((prev) => prev.filter((id) => id !== item.id))
                            }
                          />
                        ))}
                      </div>
                    ) : null}
                  </article>
                );
              })}
            </div>
          )}
        </TabsContent>
      </Tabs>

      {/* Confirm one-click space reclamation */}
      <ConfirmDialog
        open={confirmReclaim}
        onOpenChange={setConfirmReclaim}
        title="Reclaim expired and revoked storage?"
        description={
          <p>
            Permanently deletes {summary?.reclaimableCount ?? 0} expired, revoked, or abandoned
            document {summary?.reclaimableCount === 1 ? 'share' : 'shares'} and frees{' '}
            <strong>{formatBytes(summary?.reclaimableBytes ?? 0)}</strong> of R2 storage. Active
            links are untouched.
          </p>
        }
        confirmLabel={`Reclaim ${formatBytes(summary?.reclaimableBytes ?? 0)}`}
        cancelLabel="Cancel"
        danger
        pending={purge.isPending}
        error={purgeError}
        onConfirm={() =>
          purge.mutate(
            { mode: 'reclaimable' },
            {
              onSuccess: (res) => {
                toast.success({
                  title: `Reclaimed ${formatBytes(res.freedBytes)}`,
                  description: `Deleted ${res.deletedFiles} ${res.deletedFiles === 1 ? 'file' : 'files'}.`,
                });
                setSelectedIds([]);
                setConfirmReclaim(false);
              },
              onError: (err) => setPurgeError(errorMessage(err)),
            },
          )
        }
      />

      {/* Confirm bulk delete of checked rows */}
      <ConfirmDialog
        open={confirmBulkDelete}
        onOpenChange={setConfirmBulkDelete}
        title={`Delete ${selectedStats.shares} selected ${selectedStats.shares === 1 ? 'document' : 'documents'}?`}
        description={
          <p>
            Permanently removes {selectedStats.files} {selectedStats.files === 1 ? 'file' : 'files'}{' '}
            from R2 storage and frees <strong>{formatBytes(selectedStats.bytes)}</strong>. All
            selected share links stop working permanently.
          </p>
        }
        confirmLabel={`Delete and free ${formatBytes(selectedStats.bytes)}`}
        cancelLabel="Cancel"
        danger
        pending={purge.isPending}
        error={purgeError}
        onConfirm={() =>
          purge.mutate(
            { mode: 'selected', ids: activeSelection },
            {
              onSuccess: (res) => {
                toast.success({
                  title: `Deleted ${res.deletedFiles} ${res.deletedFiles === 1 ? 'file' : 'files'}`,
                  description: `Freed ${formatBytes(res.freedBytes)} of storage.`,
                });
                setSelectedIds([]);
                setConfirmBulkDelete(false);
              },
              onError: (err) => setPurgeError(errorMessage(err)),
            },
          )
        }
      />
    </>
  );
}
