import { Check, Copy } from 'lucide-react';
import { useEffect, useRef, useState, type RefObject } from 'react';
import { flushSync } from 'react-dom';
import { Button, type ButtonProps } from '@/components/ui/button';
import { toast } from '@/components/ui/toast';
import { cn } from '@/lib/cn';
import { fetchShareLink } from '@/lib/shares';

/**
 * Copies text with the Clipboard API; where that is unavailable or refused (insecure context, permissions) it
 * selects the text in `fallback` and uses the legacy copy command. Resolves false when neither worked, with the text selected.
 */
export async function copyText(
  text: string,
  fallback?: RefObject<HTMLInputElement | null>,
): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    const input = fallback?.current;
    if (!input) return false;
    input.focus();
    input.select();
    try {
      return document.execCommand('copy');
    } catch {
      return false;
    }
  }
}

/** A copy button that says "Copied" for a moment, announced to screen readers. */
export function CopyButton({
  text,
  fallback,
  label = 'Copy link',
  variant = 'secondary',
  size,
  className,
}: {
  text: string;
  fallback?: RefObject<HTMLInputElement | null>;
  label?: string;
} & Pick<ButtonProps, 'variant' | 'size' | 'className'>) {
  const [copied, setCopied] = useState(false);
  const timer = useRef<number>(undefined);
  useEffect(() => () => window.clearTimeout(timer.current), []);
  useEffect(() => {
    setCopied(false);
    window.clearTimeout(timer.current);
  }, [text]);

  const onClick = async () => {
    const ok = await copyText(text, fallback);
    if (!ok) {
      toast.error({
        title: 'Could not copy',
        description: 'The link is selected. Press Ctrl+C (Cmd+C on a Mac) to copy it.',
      });
      return;
    }
    setCopied(true);
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setCopied(false), 2000);
  };

  return (
    <>
      <Button variant={variant} size={size} onClick={onClick} className={className}>
        {copied ? <Check aria-hidden="true" /> : <Copy aria-hidden="true" />}
        {copied ? 'Copied' : label}
      </Button>
      <span role="status" className="sr-only">
        {copied ? 'Link copied to the clipboard' : ''}
      </span>
    </>
  );
}

/** The screening link as a large, selectable field with its copy button. */
export function CopyLink({ url, className }: { url: string; className?: string }) {
  const input = useRef<HTMLInputElement>(null);
  return (
    <div className={cn('flex flex-col gap-3 sm:flex-row', className)}>
      <label htmlFor="screening-link" className="sr-only">
        Screening link
      </label>
      <input
        id="screening-link"
        ref={input}
        readOnly
        value={url}
        onFocus={(e) => e.currentTarget.select()}
        className="h-14 min-w-0 flex-1 rounded-2xl border border-white/25 bg-white/10 px-5 text-base font-medium text-white selection:bg-yellow selection:text-ink focus-visible:outline-2 focus-visible:outline-yellow sm:text-lg"
      />
      <CopyButton
        text={url}
        fallback={input}
        size="lg"
        variant="primary"
        className="h-14 bg-yellow text-ink hover:bg-yellow hover:brightness-95"
      />
    </div>
  );
}

/**
 * "Copy link" for a screening that already exists. The link is fetched when the button is pressed (it is audited,
 * so never on page load), copied, and shown in a read-only field: that field is also the fallback when the browser
 * refuses clipboard access after the wait, so the sender can always copy it by hand.
 */
export function CopyShareLink({ shareId }: { shareId: string }) {
  const [url, setUrl] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);
  const field = useRef<HTMLInputElement>(null);

  const onClick = async () => {
    setBusy(true);
    try {
      const link = await fetchShareLink(shareId);
      flushSync(() => setUrl(link)); // the field must exist before the fallback selects it
      const ok = await copyText(link, field);
      setCopied(ok);
      if (!ok) {
        toast({
          title: 'Link ready to copy',
          description: 'It is selected. Press Ctrl+C (Cmd+C on a Mac) to copy it.',
        });
      }
    } catch (error) {
      const unavailable = error instanceof Error && error.message === 'link_unavailable';
      toast.error({
        title: 'Could not get the link',
        description: unavailable
          ? 'This screening was created before links were kept, so its link cannot be shown.'
          : error instanceof Error
            ? error.message
            : 'Try again.',
      });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="flex flex-wrap items-center gap-3">
      <Button variant="secondary" onClick={onClick} loading={busy}>
        {copied ? <Check aria-hidden="true" /> : <Copy aria-hidden="true" />}
        {copied ? 'Copied' : 'Copy link'}
      </Button>
      <span role="status" className="sr-only">
        {copied ? 'Link copied to the clipboard' : ''}
      </span>
      {url ? (
        <>
          <label htmlFor={`share-link-${shareId}`} className="sr-only">
            Screening link
          </label>
          <input
            id={`share-link-${shareId}`}
            ref={field}
            readOnly
            value={url}
            onFocus={(e) => e.currentTarget.select()}
            className="h-11 w-full min-w-0 rounded-xl border border-input bg-card px-4 text-sm text-foreground focus-visible:outline-2 focus-visible:outline-ring sm:w-80"
          />
        </>
      ) : null}
    </div>
  );
}
