import { assessDocumentSafety, describeDocumentFile } from '@vision/core';
import { Files, Plus } from 'lucide-react';
import { Link } from 'react-router';
import { DocumentSafetyBadge } from '@/components/documents/DocumentFileCard';
import { PageHeader } from '@/components/shell/PageHeader';
import { Button } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/empty-state';
import { useDocumentList } from '@/lib/documents';
import { formatBytes, formatDate } from '@/lib/format';

export default function DocumentsPage() {
  const list = useDocumentList();
  const items = list.data?.items ?? [];
  return (
    <>
      <PageHeader
        title="Documents"
        description="Share one or more files (up to 3 GB each) with a single controlled link."
        actions={
          <Button asChild>
            <Link to="/documents/new">
              <Plus aria-hidden="true" />
              New document
            </Link>
          </Button>
        }
      />
      {list.isPending ? (
        <p role="status" className="text-sm text-muted-foreground">
          Loading documents
        </p>
      ) : list.isError ? (
        <p role="alert" className="text-sm text-danger">
          {list.error.message}
        </p>
      ) : items.length === 0 ? (
        <EmptyState
          icon={Files}
          title="No documents yet"
          description="Upload one or more files — documents, installers (.dmg, .exe), archives, images, or media — and share one link."
          action={
            <Button asChild>
              <Link to="/documents/new">New document</Link>
            </Button>
          }
        />
      ) : (
        <ul className="grid gap-3">
          {items.map((item) => {
            const count = item.fileCount ?? item.files?.length ?? 1;
            const totalSize = item.totalSize ?? item.size;
            const fileType = item.fileType ?? describeDocumentFile(item.filename, item.contentType);
            const safety = item.safety ?? assessDocumentSafety(item.filename, item.contentType);
            const filePreview =
              count > 1 && item.files && item.files.length > 0
                ? item.files
                    .slice(0, 2)
                    .map((f) => f.filename)
                    .join(', ') + (item.files.length > 2 ? ` +${item.files.length - 2}` : '')
                : item.filename;
            return (
              <li key={item.id}>
                <Link
                  to={`/documents/${item.id}`}
                  className="flex flex-col gap-3 rounded-3xl border border-border bg-card px-5 py-4 shadow-card transition-colors hover:border-accent sm:flex-row sm:items-center sm:justify-between"
                >
                  <span className="min-w-0">
                    <span className="block truncate font-medium text-heading">{item.title}</span>
                    <span className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-sm text-muted-foreground">
                      {count > 1 ? (
                        <span className="rounded-md bg-muted px-1.5 py-0.5 text-[11px] font-medium text-foreground">
                          {count} files
                        </span>
                      ) : fileType.extension ? (
                        <span className="rounded-md bg-muted px-1.5 py-0.5 font-mono text-[11px] font-medium uppercase text-foreground">
                          {fileType.extension}
                        </span>
                      ) : null}
                      <span className="truncate">{filePreview}</span>
                      <span aria-hidden="true">·</span>
                      <span className="font-medium tabular-nums text-foreground">
                        {formatBytes(totalSize)}
                      </span>
                    </span>
                  </span>
                  <span className="flex flex-wrap items-center gap-3 sm:shrink-0">
                    <DocumentSafetyBadge safety={safety} />
                    <span className="text-sm text-muted-foreground">
                      {item.accessMode === 'public' ? 'Fully public' : 'Email required'}
                      {item.status === 'active' ? '' : ` · ${item.status}`}
                      {' · '}
                      {formatDate(item.createdAt)}
                    </span>
                  </span>
                </Link>
              </li>
            );
          })}
        </ul>
      )}
    </>
  );
}
