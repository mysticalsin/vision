import type { OfficePreview } from '@vision/core';
import { useEffect, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { ApiError, api, apiBytes } from '@/lib/api';
import { OfficeView } from './OfficeView';

export interface DocumentGrant {
  grant: string;
  fileType: 'pdf' | 'docx' | 'pptx' | 'xlsx';
  filename: string;
  watermark: boolean;
  email: string;
  download: boolean;
}

export function DocumentView({ grant }: { grant: DocumentGrant }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const [office, setOffice] = useState<OfficePreview | null>(null);
  const [error, setError] = useState('');

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        if (grant.fileType === 'pdf') {
          const file = await apiBytes(`/api/public/documents/${encodeURIComponent(grant.grant)}`);
          if (cancelled) return;
          const pdfjs = await import('pdfjs-dist');
          pdfjs.GlobalWorkerOptions.workerSrc = new URL(
            'pdfjs-dist/build/pdf.worker.min.mjs',
            import.meta.url,
          ).toString();
          const doc = await pdfjs.getDocument({ data: file.bytes.slice() }).promise;
          const page = await doc.getPage(1);
          const viewport = page.getViewport({ scale: 1.4 });
          const target = canvas.current;
          if (!target) return;
          target.width = viewport.width;
          target.height = viewport.height;
          const context = target.getContext('2d');
          if (!context) return;
          await page.render({ canvas: target, canvasContext: context, viewport }).promise;
          return;
        }
        const preview = await api<OfficePreview>(
          `/api/public/documents/${encodeURIComponent(grant.grant)}`,
        );
        if (!cancelled) setOffice(preview);
      } catch (caught) {
        if (!cancelled) setError(caught instanceof ApiError ? caught.message : 'Could not open');
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [grant]);

  async function download() {
    const file = await apiBytes(`/api/public/documents/${encodeURIComponent(grant.grant)}/file`);
    const copy = new Uint8Array(file.bytes.byteLength);
    copy.set(file.bytes);
    const blob = new Blob([copy], { type: file.contentType });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = grant.filename;
    anchor.click();
    URL.revokeObjectURL(url);
  }

  return (
    <section className="relative overflow-hidden rounded-2xl border border-white/10 bg-white">
      {error ? <p className="p-4 text-neutral-900">{error}</p> : null}
      {grant.fileType === 'pdf' ? (
        <canvas ref={canvas} className="max-w-full" />
      ) : (
        <OfficeView preview={office} />
      )}
      {grant.watermark ? (
        <div
          className="pointer-events-none absolute inset-0 flex flex-col justify-around overflow-hidden"
          aria-hidden="true"
        >
          {Array.from({ length: 8 }, (_, index) => (
            <span key={index} className="-rotate-12 text-center text-lg text-red-900/30">
              {grant.email}
            </span>
          ))}
        </div>
      ) : null}
      {grant.download ? (
        <div className="border-t border-neutral-200 p-3">
          <Button onClick={() => void download()}>Download</Button>
        </div>
      ) : null}
    </section>
  );
}
