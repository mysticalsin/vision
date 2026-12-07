import {
  DOCUMENT_MAGIC_BYTES,
  MAX_DOCUMENT_BUNDLE_FILES,
  TEXT_PREVIEW_MAX_BYTES,
  assessDocumentSafety,
  describeDocumentFile,
  documentPreviewKind,
  resolveDocumentType,
  summarizeBundleSafety,
  type DocumentSafety,
} from '@vision/core';
import { Plus, Trash2, UploadCloud } from 'lucide-react';
import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router';
import { DocumentFileCard, DocumentSafetyBadge } from '@/components/documents/DocumentFileCard';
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
  documentFilesProblem,
  uploadDocumentBundle,
  type DocumentUploadFile,
} from '@/lib/document-upload';
import type { DocumentAccess } from '@/lib/documents';
import { formatBytes } from '@/lib/format';

interface QueuedFile {
  key: string;
  file: DocumentUploadFile;
}

function fileFingerprint(file: DocumentUploadFile): string {
  const modified =
    'lastModified' in file && typeof file.lastModified === 'number' ? file.lastModified : 0;
  return `${file.name}:${file.size}:${modified}`;
}

function QueuedFileCard({
  entry,
  onRemove,
  onSafetyChange,
  disabled,
}: {
  entry: QueuedFile;
  onRemove: (key: string) => void;
  onSafetyChange: (key: string, safety: DocumentSafety) => void;
  disabled: boolean;
}) {
  const { file, key } = entry;
  const [headBytes, setHeadBytes] = useState<Uint8Array | null>(null);
  const [localObjectUrl, setLocalObjectUrl] = useState<string | null>(null);
  const [localText, setLocalText] = useState<string | null | undefined>(undefined);

  const resolvedType = useMemo(() => resolveDocumentType(file.name, file.type), [file]);
  const contentType = resolvedType?.contentType ?? 'application/octet-stream';
  const fileType = useMemo(
    () => describeDocumentFile(file.name, contentType),
    [file.name, contentType],
  );
  const safety = useMemo(
    () => assessDocumentSafety(file.name, contentType, headBytes),
    [file.name, contentType, headBytes],
  );
  const previewKind = useMemo(
    () => documentPreviewKind(contentType, file.size, safety),
    [contentType, file.size, safety],
  );

  useEffect(() => {
    onSafetyChange(key, safety);
  }, [key, safety, onSafetyChange]);

  // Inspect leading 64 bytes locally for immediate, honest magic-byte verification.
  useEffect(() => {
    if (file.size <= 0) {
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
    if (file.size <= 0 || previewKind === 'none') {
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
  }, [file, previewKind]);

  return (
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
      actions={
        <Button
          type="button"
          variant="ghost"
          size="sm"
          disabled={disabled}
          onClick={() => onRemove(key)}
          aria-label={`Remove ${file.name}`}
        >
          <Trash2 className="size-3.5" aria-hidden="true" />
          Remove
        </Button>
      }
    />
  );
}

export default function NewDocumentPage() {
  const [entries, setEntries] = useState<QueuedFile[]>([]);
  const [safetyMap, setSafetyMap] = useState<Record<string, DocumentSafety>>({});
  const [dragging, setDragging] = useState(false);
  const [access, setAccess] = useState<DocumentAccess>('email');
  const [expiry, setExpiry] = useState<ExpiryChoice>({ kind: 'days', days: 7 });
  const [title, setTitle] = useState('');
  const [message, setMessage] = useState('');
  const [progress, setProgress] = useState<{ percent: number; completed: number } | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [created, setCreated] = useState<{
    id: string;
    url: string | null;
    access: DocumentAccess;
    fileCount: number;
  } | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const titleId = useId();
  const messageId = useId();
  const fileId = useId();

  const files = useMemo(() => entries.map((entry) => entry.file), [entries]);
  const totalSize = useMemo(() => files.reduce((sum, file) => sum + file.size, 0), [files]);
  const dateProblem = expiryProblem(expiry);
  const filesProblem = documentFilesProblem(files);

  const bundleSafety = useMemo(() => {
    if (entries.length <= 1) return null;
    const list = entries.map((entry) => {
      const existing = safetyMap[entry.key];
      if (existing) return existing;
      const resolved = resolveDocumentType(entry.file.name, entry.file.type);
      return assessDocumentSafety(
        entry.file.name,
        resolved?.contentType ?? 'application/octet-stream',
      );
    });
    return summarizeBundleSafety(list);
  }, [entries, safetyMap]);

  const addFiles = useCallback((incoming: Iterable<DocumentUploadFile>) => {
    const picked = Array.from(incoming);
    if (picked.length === 0) return;
    setEntries((prev) => {
      const seen = new Set(prev.map((item) => item.key));
      const next = [...prev];
      for (const file of picked) {
        const key = fileFingerprint(file);
        if (seen.has(key)) continue;
        seen.add(key);
        next.push({ key, file });
      }
      return next;
    });
    setProblem(null);
  }, []);

  const removeFile = useCallback((key: string) => {
    setEntries((prev) => prev.filter((entry) => entry.key !== key));
    setSafetyMap((prev) => {
      if (!(key in prev)) return prev;
      const copy = { ...prev };
      delete copy[key];
      return copy;
    });
    setProblem(null);
  }, []);

  const handleSafetyChange = useCallback((key: string, safety: DocumentSafety) => {
    setSafetyMap((prev) => {
      const existing = prev[key];
      if (
        existing &&
        existing.level === safety.level &&
        existing.label === safety.label &&
        existing.detail === safety.detail &&
        existing.verified === safety.verified &&
        existing.mismatch === safety.mismatch
      ) {
        return prev;
      }
      return { ...prev, [key]: safety };
    });
  }, []);

  if (created) {
    const multiple = created.fileCount > 1;
    return (
      <>
        <PageHeader
          title="Link ready"
          description={
            created.access === 'public'
              ? multiple
                ? `Anyone with this link can download all ${created.fileCount} files.`
                : 'Anyone with this link can download the file.'
              : multiple
                ? `People confirm an email before downloading the ${created.fileCount} files.`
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
              <Link to={`/documents/${created.id}`}>
                {multiple ? 'Open files' : 'Open document'}
              </Link>
            </Button>
          </div>
        </section>
      </>
    );
  }

  const submit = () => {
    const expiryInput = toExpiryInput(expiry);
    if (files.length === 0 || !expiryInput || filesProblem || dateProblem || progress !== null) {
      return;
    }
    setProblem(null);
    setProgress({ percent: 0, completed: 0 });
    void uploadDocumentBundle({
      files,
      access,
      expiry: expiryInput,
      ...(title.trim() ? { title: title.trim() } : {}),
      ...(message.trim() ? { message: message.trim() } : {}),
      onProgress: (uploaded, total, completed) =>
        setProgress({
          percent: total === 0 ? 0 : Math.min(100, Math.round((uploaded / total) * 100)),
          completed,
        }),
    })
      .then((result) => {
        setCreated({
          id: result.id,
          url: result.share?.url ?? null,
          access: result.share?.accessMode ?? access,
          fileCount: result.fileCount ?? files.length,
        });
      })
      .catch((error: unknown) => {
        setProblem(error instanceof ApiError ? error.message : 'The upload stopped. Try again.');
      })
      .finally(() => setProgress(null));
  };

  const uploading = progress !== null;

  return (
    <>
      <PageHeader
        title="New document"
        description={`Upload one or more files (up to ${MAX_DOCUMENT_BUNDLE_FILES} files, 3 GB each) — documents, installers (.dmg, .exe), archives, images, or media.`}
      />
      <form
        className="grid max-w-3xl gap-6"
        onSubmit={(event) => {
          event.preventDefault();
          submit();
        }}
      >
        <section
          className={cn(
            'rounded-3xl border bg-card p-5 shadow-card transition-colors sm:p-7',
            dragging ? 'border-accent' : 'border-border',
          )}
          onDragOver={(event) => {
            event.preventDefault();
            setDragging(true);
          }}
          onDragLeave={(event) => {
            if (event.currentTarget.contains(event.relatedTarget as Node | null)) return;
            setDragging(false);
          }}
          onDrop={(event) => {
            event.preventDefault();
            setDragging(false);
            if (!uploading && event.dataTransfer.files?.length) {
              addFiles(event.dataTransfer.files);
            }
          }}
        >
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-2.5">
              <h2 className="text-xl font-medium text-heading">
                {entries.length > 1 ? `Files (${entries.length})` : 'Files'}
              </h2>
              {entries.length > 1 ? (
                <span className="text-sm font-medium tabular-nums text-muted-foreground">
                  {formatBytes(totalSize)}
                </span>
              ) : null}
              {bundleSafety ? <DocumentSafetyBadge safety={bundleSafety} /> : null}
            </div>
            {entries.length > 0 ? (
              <div className="flex flex-wrap items-center gap-2">
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  disabled={uploading || entries.length >= MAX_DOCUMENT_BUNDLE_FILES}
                  onClick={() => fileInputRef.current?.click()}
                >
                  <Plus className="size-3.5" aria-hidden="true" />
                  Add files
                </Button>
                {entries.length > 1 ? (
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    disabled={uploading}
                    onClick={() => {
                      setEntries([]);
                      setSafetyMap({});
                      setProblem(null);
                    }}
                  >
                    Clear all
                  </Button>
                ) : null}
              </div>
            ) : null}
          </div>
          <label htmlFor={fileId} className="sr-only">
            Document
          </label>
          <input
            ref={fileInputRef}
            id={fileId}
            type="file"
            multiple
            className="sr-only"
            onChange={(event) => {
              if (event.target.files?.length) addFiles(event.target.files);
              event.target.value = '';
            }}
          />

          {entries.length > 0 ? (
            <div className="mt-4 grid gap-3">
              {entries.map((entry) => (
                <QueuedFileCard
                  key={entry.key}
                  entry={entry}
                  disabled={uploading}
                  onRemove={removeFile}
                  onSafetyChange={handleSafetyChange}
                />
              ))}
            </div>
          ) : (
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              className={cn(
                'mt-4 flex w-full flex-col items-center justify-center gap-2 rounded-2xl border border-dashed px-6 py-10 text-center transition-colors',
                dragging
                  ? 'border-accent bg-accent/5 text-heading'
                  : 'border-border bg-muted/30 text-muted-foreground hover:border-accent/60 hover:bg-muted/50',
              )}
            >
              <UploadCloud className="size-7 text-heading" aria-hidden="true" />
              <span className="text-sm font-medium text-heading">
                Drop one or more files here, or click to browse
              </span>
              <span className="text-xs text-muted-foreground">
                PDF, Office, images, video, archives, installers (.dmg, .exe, .pkg) · up to{' '}
                {MAX_DOCUMENT_BUNDLE_FILES} files, 3 GB each
              </span>
            </button>
          )}

          {filesProblem ? (
            <p role="alert" className="mt-3 text-sm text-danger">
              {filesProblem}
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
                  Each person confirms an address before downloading.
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
            placeholder={
              entries.length > 1
                ? 'Optional. Defaults to the first file name plus count.'
                : 'Optional. The file name is used when this is empty.'
            }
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
            <span className="tabular-nums">
              {entries.length > 1
                ? `Uploading ${entries.length} files (${progress.completed}/${entries.length} done) · ${progress.percent}%`
                : `Uploading ${progress.percent}%`}
            </span>
            <div className="h-1.5 w-full overflow-hidden rounded-full bg-muted">
              <div
                className="h-full rounded-full bg-accent transition-[width] duration-150"
                style={{ width: `${progress.percent}%` }}
              />
            </div>
          </div>
        ) : null}
        <div>
          <Button
            type="submit"
            disabled={files.length === 0 || Boolean(filesProblem) || Boolean(dateProblem)}
            loading={uploading}
          >
            {entries.length > 1
              ? `Upload ${entries.length} files and create link`
              : 'Upload and create link'}
          </Button>
        </div>
      </form>
    </>
  );
}
