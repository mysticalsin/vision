import { Files, Plus } from 'lucide-react';
import { Link } from 'react-router';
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
        description="Send a large file with a link instead of an email attachment."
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
          description="Upload a file up to 3 GB and share the link."
          action={
            <Button asChild>
              <Link to="/documents/new">New document</Link>
            </Button>
          }
        />
      ) : (
        <ul className="grid gap-3">
          {items.map((item) => (
            <li key={item.id}>
              <Link
                to={`/documents/${item.id}`}
                className="flex flex-col gap-1 rounded-3xl border border-border bg-card px-5 py-4 shadow-card hover:border-accent sm:flex-row sm:items-center sm:justify-between"
              >
                <span className="min-w-0">
                  <span className="block truncate font-medium text-heading">{item.title}</span>
                  <span className="block truncate text-sm text-muted-foreground">
                    {item.filename} · {formatBytes(item.size)}
                  </span>
                </span>
                <span className="text-sm text-muted-foreground">
                  {item.accessMode === 'public' ? 'Fully public' : 'Email required'}
                  {item.status === 'active' ? '' : ` · ${item.status}`}
                  {' · '}
                  {formatDate(item.createdAt)}
                </span>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}
