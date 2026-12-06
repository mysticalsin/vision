import type { ReactNode } from 'react';
import { cn } from '@/lib/cn';
import { documentFileFacts } from '@/lib/document-file';

export function DocumentFilePanel({
  filename,
  contentType,
  size,
  tone = 'light',
  level = 2,
  showName = true,
  actions,
}: {
  filename: string;
  contentType: string;
  size: number;
  tone?: 'light' | 'dark';
  level?: 1 | 2;
  showName?: boolean;
  actions?: ReactNode;
}) {
  const facts = documentFileFacts({ filename, contentType, size });
  const strong = tone === 'dark' ? 'text-white' : 'text-heading';
  const muted = tone === 'dark' ? 'text-white/75' : 'text-muted-foreground';
  const Name = level === 1 ? 'h1' : 'h2';
  return (
    <section aria-label="File" className="grid gap-2">
      {showName ? (
        <Name
          className={cn(
            'break-all text-xl font-medium',
            level === 1 && 'text-3xl sm:text-4xl',
            strong,
          )}
        >
          {facts.filename}
        </Name>
      ) : null}
      <p className={cn('text-sm', muted)}>
        {facts.typeLabel} · {facts.sizeLabel}
      </p>
      <p className={cn('text-sm', muted)}>{facts.handling}</p>
      {actions ? <div className="mt-3 flex flex-wrap gap-3">{actions}</div> : null}
    </section>
  );
}
