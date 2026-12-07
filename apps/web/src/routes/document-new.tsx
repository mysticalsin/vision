import {
  DOCUMENT_MAGIC_BYTES,
  TEXT_PREVIEW_MAX_BYTES,
  assessDocumentSafety,
  describeDocumentFile,
  documentPreviewKind,
  resolveDocumentType,
  type DocumentSafety,
} from '@vision/core';
import { UploadCloud } from 'lucide-react';
import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router';
import { DocumentFileCard } from '@/components/documents/DocumentFileCard';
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
import { cn } from '@/lib/cn';
import {
  documentFileProblem,
  uploadDocument,
  type DocumentUploadFile,
} from '@/lib/document-upload';
import type { DocumentAccess } from '@/lib/documents';

export default function NewDocumentPage() {
  const [file, setFile] = useState<DocumentUploadFile | null>(null);
  const [headBytes, setHeadBytes] = useState<Uint8Array | null>(null);
  const [localObjectUrl, setLocalObjectUrl] = useState<string | null>(null);
  const [localText, setLocalText] = useState<string | null | undefined>(undefined);
  const [dragging, setDragging] = useState(false);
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
  const fileInputRef = useRef<HTMLInputElement>(null);
  const titleId = useId();
  const messageId = useId();
  const fileId = useId();
  const dateProblem = expiryProblem(expiry);
  const fileProblem = file ? documentFileProblem(file) : null;

  const resolvedType = useMemo(() => {
    if (!file) return null;
    return resolveDocumentType(file.name, file.type);
  }, [file]);

  const contentType = resolvedType?.contentType ?? 'application/octet-stream';

  const fileType = useMemo(
    () => (file ? describeDocumentFile(file.name, contentType) : undefined),
    [file, contentType],
  );

  const safety: DocumentSafety | undefined = useMemo(
    () => (file ? assessDocumentSafety(file.name, contentType, headBytes) : undefined),
    [file, contentType, headBytes],
  );

  const previewKind = useMemo(
    () => (file ? documentPreviewKind(contentType, file.size, safety) : 'none'),
    [file, contentType, safety],
  );

  // Inspect leading 64 bytes locally for immediate, honest magic-byte verification.
  useEffect(() => {
    if (!file || file.size <= 0) {
      setHeadBytes(null);
      return;
    }
    let cancelled = false;
    setHeadBytes(null);
    void file
      .slice(0, Math.min(file.size, DOCUMENT_MAGIC_BYTES))
      .arrayBuffer()
      .then((buf) => {
        if (!cancelled) setHeadBytes(new Uint8Array(buf));
      })
      .catch(() => {
        if (!cancelled) setHeadBytes(null);
      });
    return () => {
      cancelled = true;
    };
  }, [file]);

  // Create safe local preview URL (image/video/audio/PDF) or read plain text (<= 256 KiB).
  useEffect(() => {
    if (!file || fileProblem || previewKind === 'none') {
      setLocalObjectUrl(null);
      setLocalText(undefined);
      return;
    }

    if (previewKind === 'text') {
      setLocalObjectUrl(null);
      let cancelled = false;
      setLocalText(null);
      void file
        .slice(0, Math.min(file.size, TEXT_PREVIEW_MAX_BYTES))
        .text()
        .then((text) => {
          if (!cancelled) setLocalText(text);
        })
        .catch(() => {
          if (!cancelled) setLocalText(undefined);
        });
      return () => {
        cancelled = true;
      };
    }

    setLocalText(undefined);
    if (file instanceof Blob && typeof URL.createObjectURL === 'function') {
      const url = URL.createObjectURL(file);
      setLocalObjectUrl(url);
      return () => {
        URL.revokeObjectURL(url);
      };
    }
    setLocalObjectUrl(null);
    return undefined;
  }, [file, fileProblem, previewKind]);

  const pickFile = (next: DocumentUploadFile | null) => {
    setFile(next);
    setProblem(null);
  };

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
      <PageHeader
        title="New document"
        description="Upload any file up to 3 GB — documents, installers (.dmg, .exe), archives, images, or media."
      />
      <form
        className="grid max-w-3xl gap-6"
        onSubmit={(event) => {
          event.preventDefault();
          submit();
        }}
      >
        <section className="rounded-3xl border border-border bg-card p-5 shadow-card sm:p-7">
          <div className="flex items-center justify-between gap-3">
            <h2 className="text-xl font-medium text-heading">File</h2>
            {file ? (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={() => fileInputRef.current?.click()}
              >
                Replace file
              </Button>
            ) : null}
          </div>
          <label htmlFor={fileId} className="sr-only">
            Document
          </label>
          <input
            ref={fileInputRef}
            id={fileId}
            type="file"
            className="sr-only"
            onChange={(event) => {
              pickFile(event.target.files?.[0] ?? null);
              event.target.value = '';
            }}
          />

          {file ? (
            <div className="mt-4">
              <DocumentFileCard
                filename={file.name}
                contentType={contentType}
                size={file.size}
                fileType={fileType}
                safety={safety}
                previewKind={previewKind}
                localObjectUrl={localObjectUrl}
                localText={localText}
                className="border-border/80 bg-background/60 shadow-none"
              />
            </div>
          ) : (
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              onDragOver={(event) => {
                event.preventDefault();
                setDragging(true);
              }}
              onDragLeave={() => setDragging(false)}
              onDrop={(event) => {
                event.preventDefault();
                setDragging(false);
                pickFile(event.dataTransfer.files?.[0] ?? null);
              }}
              className={cn(
                'mt-4 flex w-full flex-col items-center justify-center gap-2 rounded-2xl border border-dashed px-6 py-10 text-center transition-colors',
                dragging
                  ? 'border-accent bg-accent/5 text-heading'
                  : 'border-border bg-muted/30 text-muted-foreground hover:border-accent/60 hover:bg-muted/50',
              )}
            >
              <UploadCloud className="size-7 text-heading" aria-hidden="true" />
              <span className="text-sm font-medium text-heading">
                Drop any file here, or click to browse
              </span>
              <span className="text-xs text-muted-foreground">
                PDF, Office, images, video, archives, installers (.dmg, .exe, .pkg) · up to 3 GB
              </span>
            </button>
          )}

          {fileProblem ? (
            <p role="alert" className="mt-3 text-sm text-danger">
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
          <div role="status" className="grid gap-1.5 text-sm text-muted-foreground">
            <span className="tabular-nums">Uploading {progress}%</span>
            <div className="h-1.5 w-full overflow-hidden rounded-full bg-muted">
              <div
                className="h-full rounded-full bg-accent transition-[width] duration-150"
                style={{ width: `${progress}%` }}
              />
            </div>
          </div>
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
