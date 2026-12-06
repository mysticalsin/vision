import { useId, useState } from 'react';
import { Link } from 'react-router';
import { resolveDocumentType } from '@vision/core';
import { DocumentFilePanel } from '@/components/documents/DocumentFilePanel';
import {
  ExpiryPicker,
  expiryProblem,
  toExpiryInput,
  type ExpiryChoice,
} from '@/components/share/ExpiryPicker';
import { PageHeader } from '@/components/shell/PageHeader';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { toast } from '@/components/ui/toast';
import { ApiError } from '@/lib/api';
import {
  documentFileProblem,
  uploadDocument,
  type DocumentUploadFile,
} from '@/lib/document-upload';
import type { DocumentAccess } from '@/lib/documents';

export default function NewDocumentPage() {
  const [file, setFile] = useState<DocumentUploadFile | null>(null);
  const [access, setAccess] = useState<DocumentAccess>('email');
  const [expiry, setExpiry] = useState<ExpiryChoice>({ kind: 'days', days: 7 });
  const [title, setTitle] = useState('');
  const [message, setMessage] = useState('');
  const [progress, setProgress] = useState<number | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [created, setCreated] = useState<{
    id: string;
    url: string | null;
    access: DocumentAccess;
  } | null>(null);
  const titleId = useId();
  const messageId = useId();
  const fileId = useId();
  const dateProblem = expiryProblem(expiry);
  const fileProblem = file ? documentFileProblem(file) : null;

  if (created) {
    return (
      <>
        <PageHeader
          title="Link ready"
          description={
            created.access === 'public'
              ? 'Anyone with this link can download the file.'
              : 'People confirm an email before the file downloads.'
          }
        />
        <section className="max-w-xl rounded-3xl border border-border bg-card p-6 shadow-card">
          {created.url ? (
            <p className="break-all font-medium text-heading">{created.url}</p>
          ) : (
            <p>The link is saved on the document.</p>
          )}
          <div className="mt-5 flex flex-wrap gap-3">
            {created.url ? (
              <Button
                onClick={() => {
                  void navigator.clipboard.writeText(created.url ?? '').then(
                    () => toast.success({ title: 'Link copied' }),
                    () => toast.error({ title: 'Could not copy the link' }),
                  );
                }}
              >
                Copy link
              </Button>
            ) : null}
            <Button variant="secondary" asChild>
              <Link to={`/documents/${created.id}`}>Open document</Link>
            </Button>
          </div>
        </section>
      </>
    );
  }

  const submit = () => {
    const expiryInput = toExpiryInput(expiry);
    if (!file || !expiryInput || fileProblem || dateProblem || progress !== null) return;
    setProblem(null);
    setProgress(0);
    void uploadDocument({
      file,
      access,
      expiry: expiryInput,
      ...(title.trim() ? { title: title.trim() } : {}),
      ...(message.trim() ? { message: message.trim() } : {}),
      onProgress: (uploaded, total) =>
        setProgress(total === 0 ? 0 : Math.round((uploaded / total) * 100)),
    })
      .then((result) => {
        setCreated({
          id: result.id,
          url: result.share?.url ?? null,
          access: result.share?.accessMode ?? access,
        });
      })
      .catch((error: unknown) => {
        setProblem(error instanceof ApiError ? error.message : 'The upload stopped. Try again.');
      })
      .finally(() => setProgress(null));
  };

  return (
    <>
      <PageHeader title="New document" description="Any file, up to 3 GB." />
      <form
        className="grid max-w-3xl gap-6"
        onSubmit={(event) => {
          event.preventDefault();
          submit();
        }}
      >
        <section className="rounded-3xl border border-border bg-card p-5 shadow-card sm:p-7">
          <h2 className="text-xl font-medium text-heading">File</h2>
          <label htmlFor={fileId} className="mt-4 block text-sm font-medium">
            File
          </label>
          <input
            id={fileId}
            type="file"
            className="mt-2 block w-full text-sm"
            onChange={(event) => {
              const next = event.target.files?.[0] ?? null;
              setFile(next);
              setProblem(null);
            }}
          />
          {file ? (
            <div className="mt-4">
              <DocumentFilePanel
                filename={file.name}
                contentType={resolveDocumentType(file.name, file.type).contentType}
                size={file.size}
              />
            </div>
          ) : null}
          {fileProblem ? (
            <p role="alert" className="mt-2 text-sm text-danger">
              {fileProblem}
            </p>
          ) : null}
        </section>

        <section className="rounded-3xl border border-border bg-card p-5 shadow-card sm:p-7">
          <h2 className="text-xl font-medium text-heading">Who can download</h2>
          <fieldset className="mt-4 grid gap-3">
            <legend className="sr-only">Who can download</legend>
            <label className="flex items-start gap-3 text-sm">
              <input
                type="radio"
                name="document-access"
                className="mt-1"
                checked={access === 'email'}
                onChange={() => setAccess('email')}
              />
              <span>
                <span className="font-medium">Email required</span>
                <span className="mt-0.5 block text-muted-foreground">
                  Each person confirms an address before the file downloads.
                </span>
              </span>
            </label>
            <label className="flex items-start gap-3 text-sm">
              <input
                type="radio"
                name="document-access"
                className="mt-1"
                checked={access === 'public'}
                onChange={() => setAccess('public')}
              />
              <span>
                <span className="font-medium">Fully public</span>
                <span className="mt-0.5 block text-muted-foreground">
                  Anyone with the link can download. No email.
                </span>
              </span>
            </label>
          </fieldset>
        </section>

        <section className="rounded-3xl border border-border bg-card p-5 shadow-card sm:p-7">
          <h2 className="text-xl font-medium text-heading">How long</h2>
          <div className="mt-4">
            <ExpiryPicker value={expiry} onChange={setExpiry} />
          </div>
        </section>

        <section className="rounded-3xl border border-border bg-card p-5 shadow-card sm:p-7">
          <h2 className="text-xl font-medium text-heading">Title and note</h2>
          <label htmlFor={titleId} className="mt-4 block text-sm font-medium">
            Title
          </label>
          <Input
            id={titleId}
            value={title}
            maxLength={200}
            placeholder="Optional. The file name is used when this is empty."
            onChange={(event) => setTitle(event.target.value)}
          />
          <label htmlFor={messageId} className="mt-4 block text-sm font-medium">
            Note
          </label>
          <textarea
            id={messageId}
            value={message}
            maxLength={2000}
            rows={4}
            className="mt-2 w-full rounded-2xl border border-border bg-background px-3 py-2 text-sm"
            placeholder="Optional. Shown on the download page."
            onChange={(event) => setMessage(event.target.value)}
          />
        </section>

        {problem ? (
          <p role="alert" className="text-sm text-danger">
            {problem}
          </p>
        ) : null}
        {progress !== null ? (
          <p role="status" className="text-sm text-muted-foreground">
            Uploading {progress}%
          </p>
        ) : null}
        <div>
          <Button
            type="submit"
            disabled={!file || Boolean(fileProblem) || Boolean(dateProblem)}
            loading={progress !== null}
          >
            Upload and create link
          </Button>
        </div>
      </form>
    </>
  );
}
