import { useState } from 'react';
import { Link, useParams } from 'react-router';
import { DocumentAccessButton } from '@/components/documents/DocumentAccessButton';
import { DocumentFileCard } from '@/components/documents/DocumentFileCard';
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
import { isStatus } from '@/lib/viewer';
import { useDocument, useRevokeDocument } from '@/lib/documents';
import { formatBytes, formatDate } from '@/lib/format';

export default function DocumentDetailPage() {
  const { id = '' } = useParams();
  const detail = useDocument(id);
  const revoke = useRevokeDocument(id);
  const [confirmRevoke, setConfirmRevoke] = useState(false);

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
  const fileBase =
    doc.status === 'ready' ? `/api/documents/${encodeURIComponent(doc.id)}/file` : undefined;
  return (
    <>
      <PageHeader
        title={doc.title}
        description={`${doc.filename} · ${formatBytes(doc.size)} · ${formatDate(doc.createdAt)}`}
        actions={
          live && share ? (
            <div className="flex flex-wrap gap-3">
              <DocumentAccessButton documentId={doc.id} accessMode={share.accessMode} />
              <Button variant="secondary" onClick={() => setConfirmRevoke(true)}>
                Revoke link
              </Button>
            </div>
          ) : null
        }
      />
      <div className="grid max-w-3xl gap-5">
        <DocumentFileCard
          filename={doc.filename}
          contentType={doc.contentType}
          size={doc.size}
          fileType={doc.fileType}
          safety={doc.safety}
          previewKind={doc.previewKind}
          downloadUrl={fileBase}
          inlineUrl={fileBase ? `${fileBase}?disposition=inline` : undefined}
        />
        <section className="rounded-3xl border border-border bg-card p-6 shadow-card">
          <p className="text-sm text-muted-foreground">
            {share?.accessMode === 'public' ? 'Fully public. No email.' : 'Email required.'}
            {share?.status === 'revoked' ? ' This link has been revoked.' : ''}
            {share?.status === 'expired' ? ' This link has expired.' : ''}
          </p>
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
    </>
  );
}
