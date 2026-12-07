import { hasSection } from '@vision/core';
import { Trash2 } from 'lucide-react';
import { useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { ConfirmDialog } from '@/components/admin/ConfirmDialog';
import { DocumentAccessButton } from '@/components/documents/DocumentAccessButton';
import { DocumentFileCard, DocumentSafetyBadge } from '@/components/documents/DocumentFileCard';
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
import { toast } from '@/components/ui/toast';
import { useMe } from '@/lib/auth';
import {
  useDeleteDocument,
  useDocument,
  useRevokeDocument,
  type DocumentFileEntry,
} from '@/lib/documents';
import { formatBytes, formatDate } from '@/lib/format';
import { errorMessage } from '@/lib/portal';
import { isStatus } from '@/lib/viewer';

export default function DocumentDetailPage() {
  const { id = '' } = useParams();
  const navigate = useNavigate();
  const me = useMe();
  const isAdmin = hasSection(me.data?.sections, 'platform.admin');
  const detail = useDocument(id);
  const revoke = useRevokeDocument(id);
  const del = useDeleteDocument();
  const [confirmRevoke, setConfirmRevoke] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);

  if (detail.isPending) {
    return (
      <>
        <PageHeader title="Document" />
        <p role="status" className="text-sm text-muted-foreground">
          Loading document
        </p>
      </>
    );
  }
  if (detail.isError) {
    return (
      <>
        <PageHeader
          title={
            isStatus(detail.error, 404) ? 'Document not found' : 'Could not load this document'
          }
        />
        <Button variant="secondary" asChild>
          <Link to="/documents">Back to documents</Link>
        </Button>
      </>
    );
  }

  const doc = detail.data;
  const share = doc.share;
  const live = share?.status === 'active';
  const files: DocumentFileEntry[] =
    doc.files && doc.files.length > 0
      ? doc.files
      : [
          {
            id: doc.id,
            filename: doc.filename,
            contentType: doc.contentType,
            size: doc.size,
            preview: doc.preview,
            ...(doc.previewKind ? { previewKind: doc.previewKind } : {}),
            ...(doc.fileType ? { fileType: doc.fileType } : {}),
            ...(doc.safety ? { safety: doc.safety } : {}),
          },
        ];
  const isBundle = files.length > 1;
  const totalSize = doc.totalSize ?? files.reduce((sum, file) => sum + file.size, 0);

  return (
    <>
      <PageHeader
        title={doc.title}
        description={
          isBundle
            ? `${files.length} files · ${formatBytes(totalSize)} · ${formatDate(doc.createdAt)}`
            : `${doc.filename} · ${formatBytes(doc.size)} · ${formatDate(doc.createdAt)}`
        }
        actions={
          live || isAdmin ? (
            <div className="flex flex-wrap gap-3">
              {live && share ? (
                <>
                  <DocumentAccessButton documentId={doc.id} accessMode={share.accessMode} />
                  <Button variant="secondary" onClick={() => setConfirmRevoke(true)}>
                    Revoke link
                  </Button>
                </>
              ) : null}
              {isAdmin ? (
                <Button
                  variant="secondary"
                  className="text-danger hover:border-danger"
                  onClick={() => {
                    setDeleteError(null);
                    setConfirmDelete(true);
                  }}
                >
                  <Trash2 className="size-4" aria-hidden="true" />
                  Delete
                </Button>
              ) : null}
            </div>
          ) : null
        }
      />
      <div className="grid max-w-3xl gap-5">
        <section className="rounded-3xl border border-border bg-card p-6 shadow-card">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <p className="text-sm text-muted-foreground">
              {share?.accessMode === 'public' ? 'Fully public. No email.' : 'Email required.'}
              {share?.status === 'revoked' ? ' This link has been revoked.' : ''}
              {share?.status === 'expired' ? ' This link has expired.' : ''}
            </p>
            {isBundle && doc.safety ? <DocumentSafetyBadge safety={doc.safety} /> : null}
          </div>
          {share?.url && live ? (
            <p className="mt-4 break-all font-medium text-heading">{share.url}</p>
          ) : null}
          {share?.url && live ? (
            <Button
              className="mt-4"
              onClick={() => {
                void navigator.clipboard.writeText(share.url ?? '').then(
                  () => toast.success({ title: 'Link copied' }),
                  () => toast.error({ title: 'Could not copy the link' }),
                );
              }}
            >
              Copy link
            </Button>
          ) : null}
          {doc.message ? <p className="mt-4 whitespace-pre-wrap text-sm">{doc.message}</p> : null}
          {share?.accessMode === 'email' && doc.viewers.length > 0 ? (
            <ul className="mt-6 grid gap-2 text-sm" aria-label="People who confirmed an email">
              {doc.viewers.map((viewer) => (
                <li key={viewer.email}>{viewer.email}</li>
              ))}
            </ul>
          ) : null}
        </section>

        <div className="grid gap-4">
          {files.map((file) => {
            const fileBase =
              doc.status === 'ready'
                ? `/api/documents/${encodeURIComponent(file.id)}/file`
                : undefined;
            return (
              <DocumentFileCard
                key={file.id}
                filename={file.filename}
                contentType={file.contentType}
                size={file.size}
                fileType={file.fileType}
                safety={file.safety}
                previewKind={file.previewKind}
                downloadUrl={fileBase}
                inlineUrl={fileBase ? `${fileBase}?disposition=inline` : undefined}
              />
            );
          })}
        </div>
      </div>
      <Dialog
        open={confirmRevoke}
        onOpenChange={(open) => !revoke.isPending && setConfirmRevoke(open)}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Revoke this link?</DialogTitle>
            <DialogDescription>
              The file stops downloading for everyone, including people who already confirmed an
              email.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button
              variant="ghost"
              onClick={() => setConfirmRevoke(false)}
              disabled={revoke.isPending}
            >
              Cancel
            </Button>
            <Button
              loading={revoke.isPending}
              onClick={() =>
                revoke.mutate(undefined, {
                  onSuccess: () => {
                    setConfirmRevoke(false);
                    toast.success({ title: 'Link revoked' });
                  },
                  onError: (error) =>
                    toast.error({
                      title: 'Could not revoke the link',
                      description: error instanceof Error ? error.message : 'Try again.',
                    }),
                })
              }
            >
              Revoke link
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      <ConfirmDialog
        open={confirmDelete}
        onOpenChange={setConfirmDelete}
        title="Delete document permanently?"
        description={
          <>
            <p>
              Permanently deletes <strong>{doc.title}</strong> ({files.length}{' '}
              {files.length === 1 ? 'file' : 'files'} · {formatBytes(totalSize)}) from R2 storage
              and frees {formatBytes(totalSize)}.
            </p>
            <p>The share link stops working permanently. This cannot be undone.</p>
          </>
        }
        confirmLabel={`Delete and free ${formatBytes(totalSize)}`}
        cancelLabel="Cancel"
        danger
        pending={del.isPending}
        error={deleteError}
        onConfirm={() =>
          del.mutate(
            { id: doc.id, scope: 'bundle' },
            {
              onSuccess: (res) => {
                setConfirmDelete(false);
                toast.success({
                  title: `Deleted ${res.deletedFiles} ${res.deletedFiles === 1 ? 'file' : 'files'}`,
                  description: `Freed ${formatBytes(res.freedBytes)} of storage.`,
                });
                void navigate('/admin/documents', { replace: true });
              },
              onError: (err) => setDeleteError(errorMessage(err)),
            },
          )
        }
      />
    </>
  );
}
