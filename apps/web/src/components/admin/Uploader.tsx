import { useState } from 'react';
import { Upload } from 'lucide-react';
import { useDropzone } from 'react-dropzone';
import { UploadQueue } from '@/components/admin/UploadQueue';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/cn';
import { formatBytes } from '@/lib/format';
import { resumableUploads, type UploadKind, type UploadResult } from '@/lib/multipart';
import { useUploads } from '@/lib/use-uploads';

const FINAL_ACCEPT = {
  'video/mp4': ['.mp4', '.m4v'],
  'video/quicktime': ['.mov'],
  'video/webm': ['.webm'],
  'video/x-matroska': ['.mkv'],
};

export interface UploaderProps {
  kind: UploadKind;
  /** Final: replace this video with a new version. Source: the video the files belong to. */
  videoId?: string;
  onDone?: (result: UploadResult, file: File) => void;
}

/**
 * Drag-and-drop (or choose) files, send them in resumable parts, and watch each one. Built on react-dropzone for
 * the drop handling; the upload itself is our own multipart client.
 */
export function Uploader({ kind, videoId, onDone }: UploaderProps) {
  const [synthetic, setSynthetic] = useState(false);
  const showSynthetic = kind === 'final' && videoId === undefined;
  const uploads = useUploads({
    kind,
    videoId,
    synthetic: showSynthetic && synthetic,
    onDone,
  });
  // A small read of localStorage per render: it must reflect uploads that finished or were cancelled meanwhile.
  const unfinished = resumableUploads(kind, videoId);
  const waiting = unfinished.filter(
    (u) => !uploads.items.some((i) => i.file.name === u.name && i.file.size === u.size),
  );

  const { getRootProps, getInputProps, isDragActive, open } = useDropzone({
    onDrop: (accepted, rejected) => {
      // A refused file is listed with the reason (useUploads checks type and size itself).
      uploads.add([...accepted, ...rejected.map((r) => r.file)]);
    },
    ...(kind === 'final' ? { accept: FINAL_ACCEPT } : {}),
    multiple: true,
    noClick: true,
    noKeyboard: true,
  });

  const title = kind === 'final' ? 'Drop finished videos here' : 'Drop source files here';
  const hint =
    kind === 'final'
      ? 'MP4, MOV, WebM or MKV, up to 10 GiB each.'
      : 'Any file type, up to 10 GiB each. Source files stay admin-only.';

  return (
    <div className="grid gap-5">
      <div
        {...getRootProps({
          className: cn(
            'flex flex-col items-center gap-3 rounded-3xl border-2 border-dashed px-6 py-12 text-center transition-[border-color,background-color] duration-150 motion-reduce:transition-none',
            isDragActive ? 'border-primary bg-accent' : 'border-input bg-card/60',
          ),
        })}
      >
        <input
          {...getInputProps({
            'aria-label': kind === 'final' ? 'Choose videos' : 'Choose source files',
          })}
        />
        <span className="grid h-14 w-24 place-items-center rounded-full bg-accent text-accent-foreground">
          <Upload className="size-6" aria-hidden="true" />
        </span>
        <p className="text-lg font-medium text-heading">
          {isDragActive ? 'Drop to upload' : title}
        </p>
        <p className="max-w-md text-sm text-muted-foreground">{hint}</p>
        <Button onClick={open} variant={kind === 'final' ? 'primary' : 'secondary'}>
          {kind === 'final' ? 'Choose videos' : 'Choose files'}
        </Button>
      </div>

      {showSynthetic ? (
        <div className="max-w-xl">
          <label
            className="flex items-start gap-3 text-sm font-medium text-heading"
            htmlFor="synthetic-story"
          >
            <input
              id="synthetic-story"
              className="mt-0.5"
              type="checkbox"
              checked={synthetic}
              onChange={(event) => setSynthetic(event.target.checked)}
              aria-describedby="synthetic-story-help"
            />
            Synthetic test story
          </label>
          <p id="synthetic-story-help" className="mt-1 pl-7 text-sm text-muted-foreground">
            Marks this new video as fictional, so a problem room can use it as proof. Leave it off
            for a real video.
          </p>
        </div>
      ) : null}

      {waiting.length > 0 ? (
        <div className="rounded-2xl border border-border bg-accent/50 p-4 text-sm text-accent-foreground">
          <p className="font-medium">Unfinished uploads from earlier</p>
          <p className="mt-1">
            Choose the same file again to carry on where it stopped:{' '}
            {waiting.map((u) => `${u.name} (${formatBytes(u.size)})`).join(', ')}.
          </p>
        </div>
      ) : null}

      <UploadQueue
        items={uploads.items}
        onPause={uploads.pause}
        onResume={uploads.resume}
        onCancel={uploads.cancel}
        onRetry={uploads.retry}
        onDismiss={uploads.dismiss}
      />
    </div>
  );
}
