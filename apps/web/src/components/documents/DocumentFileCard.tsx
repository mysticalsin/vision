import {
  assessDocumentSafety,
  describeDocumentFile,
  documentPreviewKind,
  type DocumentFileCategory,
  type DocumentFileMeta,
  type DocumentPreviewKind,
  type DocumentSafety,
} from '@vision/core';
import {
  AlertTriangle,
  Download,
  ExternalLink,
  File,
  FileArchive,
  FileCode2,
  FileText,
  Film,
  Image as ImageIcon,
  Music,
  Package,
  ShieldAlert,
  ShieldCheck,
} from 'lucide-react';
import { useEffect, useState, type ReactNode } from 'react';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/cn';
import { formatBytes } from '@/lib/format';

function categoryIcon(category: DocumentFileCategory) {
  switch (category) {
    case 'image':
      return ImageIcon;
    case 'video':
      return Film;
    case 'audio':
      return Music;
    case 'archive':
      return FileArchive;
    case 'installer':
      return Package;
    case 'code':
      return FileCode2;
    case 'document':
      return FileText;
    default:
      return File;
  }
}

export function DocumentSafetyBadge({
  safety,
  surface = 'light',
  className,
}: {
  safety: DocumentSafety;
  surface?: 'light' | 'dark';
  className?: string;
}) {
  const Icon =
    safety.level === 'safe'
      ? ShieldCheck
      : safety.level === 'executable'
        ? AlertTriangle
        : ShieldAlert;

  const tone =
    surface === 'dark'
      ? safety.level === 'safe'
        ? 'bg-emerald-500/15 text-emerald-300 ring-1 ring-emerald-400/25'
        : safety.level === 'executable'
          ? 'bg-rose-500/15 text-rose-200 ring-1 ring-rose-400/30'
          : 'bg-amber-400/15 text-amber-200 ring-1 ring-amber-300/25'
      : safety.level === 'safe'
        ? 'bg-success-soft text-success-text'
        : safety.level === 'executable'
          ? 'bg-danger-soft text-danger'
          : 'bg-warning-soft text-warning-text';

  return (
    <span
      className={cn(
        'inline-flex items-center gap-1.5 whitespace-nowrap rounded-full px-2.5 py-1 text-xs font-medium',
        tone,
        className,
      )}
    >
      <Icon className="size-3.5 shrink-0" aria-hidden="true" />
      <span>{safety.label}</span>
    </span>
  );
}

function TextPreview({
  url,
  localText,
  surface,
}: {
  url?: string | undefined;
  localText?: string | null | undefined;
  surface: 'light' | 'dark';
}) {
  const [fetched, setFetched] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    if (localText !== undefined || !url) return;
    const controller = new AbortController();
    setFetched(null);
    setFailed(false);
    void fetch(url, { credentials: 'same-origin', signal: controller.signal })
      .then((res) => (res.ok ? res.text() : Promise.reject(new Error('preview failed'))))
      .then((text) => setFetched(text))
      .catch((err: unknown) => {
        if ((err as { name?: string })?.name !== 'AbortError') setFailed(true);
      });
    return () => controller.abort();
  }, [url, localText]);

  const text = localText !== undefined ? localText : fetched;
  if (failed) return null;
  if (text === null) {
    return (
      <div
        className={cn(
          'rounded-2xl px-4 py-6 text-xs',
          surface === 'dark'
            ? 'bg-white/[0.04] text-white/50'
            : 'bg-muted/60 text-muted-foreground',
        )}
      >
        Loading preview…
      </div>
    );
  }

  return (
    <pre
      className={cn(
        'max-h-80 overflow-auto whitespace-pre-wrap break-words rounded-2xl p-4 font-mono text-xs leading-relaxed',
        surface === 'dark'
          ? 'border border-white/10 bg-black/40 text-white/85'
          : 'border border-border bg-muted/40 text-foreground',
      )}
    >
      {text}
    </pre>
  );
}

export interface DocumentFileCardProps {
  filename: string;
  contentType: string;
  size: number;
  fileType?: DocumentFileMeta | undefined;
  safety?: DocumentSafety | undefined;
  previewKind?: DocumentPreviewKind | undefined;
  /** Remote download URL (`GET /api/.../file`). */
  downloadUrl?: string | undefined;
  /** Remote inline preview URL (`GET /api/.../file?disposition=inline`). */
  inlineUrl?: string | undefined;
  /** Local object URL (for instant pre-upload image/video/audio preview). */
  localObjectUrl?: string | null | undefined;
  /** Local plain-text snippet (for instant pre-upload text preview). */
  localText?: string | null | undefined;
  surface?: 'light' | 'dark';
  /** Optional extra footer actions rendered alongside Download / Preview PDF. */
  actions?: ReactNode;
  className?: string;
}

/**
 * Unified, scannable file preview card: format badge, exact size, honest safety status,
 * safe inline preview (image / video / audio / text / PDF link), and download action.
 */
export function DocumentFileCard({
  filename,
  contentType,
  size,
  fileType,
  safety,
  previewKind,
  downloadUrl,
  inlineUrl,
  localObjectUrl,
  localText,
  surface = 'light',
  actions,
  className,
}: DocumentFileCardProps) {
  const resolvedType = fileType ?? describeDocumentFile(filename, contentType);
  const resolvedSafety = safety ?? assessDocumentSafety(filename, contentType);
  const resolvedPreview = previewKind ?? documentPreviewKind(contentType, size, resolvedSafety);
  const Icon = categoryIcon(resolvedType.category);
  const mediaSrc = localObjectUrl ?? inlineUrl;
  const dark = surface === 'dark';

  const hasMediaPreview =
    (resolvedPreview === 'image' || resolvedPreview === 'video' || resolvedPreview === 'audio') &&
    Boolean(mediaSrc);
  const hasTextPreview =
    resolvedPreview === 'text' && (localText !== undefined || Boolean(downloadUrl));

  return (
    <div
      className={cn(
        'grid gap-4 rounded-3xl border p-5 sm:p-6',
        dark
          ? 'border-white/12 bg-white/[0.06] text-white backdrop-blur-md'
          : 'border-border bg-card text-foreground shadow-card',
        className,
      )}
    >
      {/* Identity, type, and exact size */}
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="flex min-w-0 items-start gap-3.5">
          <div
            className={cn(
              'grid size-11 shrink-0 place-items-center rounded-2xl',
              dark ? 'bg-white/10 text-white' : 'bg-muted text-heading',
            )}
          >
            <Icon className="size-5" aria-hidden="true" />
          </div>
          <div className="min-w-0">
            <p
              className={cn('truncate text-base font-medium', dark ? 'text-white' : 'text-heading')}
              title={filename}
            >
              {filename}
            </p>
            <div
              className={cn(
                'mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs',
                dark ? 'text-white/65' : 'text-muted-foreground',
              )}
            >
              {resolvedType.extension ? (
                <span
                  className={cn(
                    'rounded-md px-1.5 py-0.5 font-mono text-[11px] font-medium uppercase tracking-wide',
                    dark ? 'bg-white/10 text-white/90' : 'bg-muted text-foreground',
                  )}
                >
                  {resolvedType.extension}
                </span>
              ) : null}
              <span>{resolvedType.label}</span>
              <span aria-hidden="true">·</span>
              <span
                className={cn('font-medium tabular-nums', dark ? 'text-white/90' : 'text-heading')}
                title={`${size.toLocaleString()} bytes`}
              >
                {formatBytes(size)}
              </span>
            </div>
          </div>
        </div>
        <DocumentSafetyBadge safety={resolvedSafety} surface={surface} />
      </div>

      {/* Concise safety explanation */}
      <p
        className={cn(
          'text-xs leading-relaxed',
          resolvedSafety.level === 'executable'
            ? dark
              ? 'text-rose-200/90'
              : 'text-danger'
            : resolvedSafety.level === 'caution'
              ? dark
                ? 'text-amber-200/90'
                : 'text-warning-text'
              : dark
                ? 'text-white/65'
                : 'text-muted-foreground',
        )}
      >
        {resolvedSafety.detail}
      </p>

      {/* Safe inline preview */}
      {hasMediaPreview && resolvedPreview === 'image' && mediaSrc ? (
        <div
          className={cn(
            'overflow-hidden rounded-2xl border',
            dark ? 'border-white/10 bg-black/35' : 'border-border bg-muted/40',
          )}
        >
          <img
            src={mediaSrc}
            alt={filename}
            className="mx-auto max-h-[420px] w-full object-contain"
          />
        </div>
      ) : null}

      {hasMediaPreview && resolvedPreview === 'video' && mediaSrc ? (
        <video
          src={mediaSrc}
          controls
          preload="metadata"
          className="max-h-[420px] w-full rounded-2xl bg-black"
        />
      ) : null}

      {hasMediaPreview && resolvedPreview === 'audio' && mediaSrc ? (
        <audio src={mediaSrc} controls preload="metadata" className="w-full" />
      ) : null}

      {hasTextPreview ? (
        <TextPreview url={downloadUrl} localText={localText} surface={surface} />
      ) : null}

      {/* Actions */}
      {downloadUrl || (resolvedPreview === 'pdf' && mediaSrc) || actions ? (
        <div className="flex flex-wrap items-center gap-3 pt-1">
          {downloadUrl ? (
            <Button asChild>
              <a href={downloadUrl}>
                <Download className="size-4" aria-hidden="true" />
                Download
              </a>
            </Button>
          ) : null}
          {resolvedPreview === 'pdf' && mediaSrc ? (
            <Button variant="secondary" asChild>
              <a href={mediaSrc} target="_blank" rel="noreferrer">
                <ExternalLink className="size-4" aria-hidden="true" />
                Preview PDF
              </a>
            </Button>
          ) : null}
          {actions}
        </div>
      ) : null}
    </div>
  );
}
