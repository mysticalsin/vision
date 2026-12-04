import { X } from 'lucide-react';
import { useId, useState, type ClipboardEvent, type KeyboardEvent } from 'react';
import { cn } from '@/lib/cn';
import { MAX_RECIPIENTS, parseRecipients } from '@/lib/shares';

export interface RecipientInputProps {
  value: readonly string[];
  onChange: (next: string[]) => void;
  max?: number;
  className?: string;
}

const quote = (items: readonly string[]) => items.map((i) => `“${i}”`).join(', ');

/**
 * Email chips. Type or paste any mix of addresses separated by commas, spaces, semicolons or new lines:
 * valid ones become chips (lower-cased, no duplicates, at most `max`), the rest stay in the field with a message.
 * Pattern: the shadcn/ui "tags input" composition, built on a plain input (no extra dependency).
 */
export function RecipientInput({
  value,
  onChange,
  max = MAX_RECIPIENTS,
  className,
}: RecipientInputProps) {
  const [draft, setDraft] = useState('');
  const [error, setError] = useState<string | null>(null);
  const errorId = useId();
  const limitMessage = `You can invite up to ${max} recipients.`;

  /** The limit sentence is only true while the list is full. */
  const releaseLimit = (count: number) => {
    if (count < max) setError((current) => (current === limitMessage ? null : current));
  };

  /** Adds what can be added from `text`; returns the text left over (what could not be). */
  const commit = (text: string): string => {
    if (!text.trim()) return '';
    const { valid, invalid } = parseRecipients(text);
    const next = [...value];
    let overflow = false;
    for (const email of valid) {
      if (next.includes(email)) continue;
      if (next.length >= max) {
        overflow = true;
        break;
      }
      next.push(email);
    }
    if (next.length !== value.length) onChange(next);
    if (overflow) setError(limitMessage);
    else if (invalid.length === 1) setError(`${quote(invalid)} is not an email address`);
    else if (invalid.length > 1) setError(`${quote(invalid)} are not email addresses`);
    else setError(null);
    return invalid.join(' ');
  };

  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter') {
      // Never submits the form around this field, even with nothing typed.
      e.preventDefault();
      if (draft.trim()) setDraft(commit(draft));
    } else if ([',', ';', ' '].includes(e.key) && draft.trim()) {
      e.preventDefault();
      setDraft(commit(draft));
    } else if (e.key === 'Backspace' && draft === '' && value.length > 0) {
      const next = value.slice(0, -1);
      onChange(next);
      releaseLimit(next.length);
    }
  };

  const onPaste = (e: ClipboardEvent<HTMLInputElement>) => {
    const text = e.clipboardData.getData('text');
    if (!/[\s,;]/.test(text.trim())) return; // one word: let the field take it
    e.preventDefault();
    setDraft(commit(`${draft} ${text}`));
  };

  return (
    <div className={className}>
      <div
        className={cn(
          'flex min-h-12 flex-wrap items-center gap-2 rounded-xl border border-input bg-card px-3 py-2 transition-[border-color] duration-150 focus-within:border-primary focus-within:outline-2 focus-within:outline-offset-1 focus-within:outline-ring',
          error && 'border-danger',
        )}
      >
        <ul className="contents" aria-label="Recipients added">
          {value.map((email) => (
            <li
              key={email}
              className="inline-flex max-w-full items-center gap-1 rounded-full bg-accent py-1 pl-3.5 pr-1 text-sm font-medium text-accent-foreground"
            >
              <span className="truncate">{email}</span>
              <button
                type="button"
                aria-label={`Remove ${email}`}
                onClick={() => {
                  const next = value.filter((v) => v !== email);
                  onChange(next);
                  releaseLimit(next.length);
                }}
                className="inline-flex size-6 shrink-0 items-center justify-center rounded-full transition-colors hover:bg-primary hover:text-primary-foreground focus-visible:outline-2 focus-visible:outline-ring"
              >
                <X className="size-3.5" aria-hidden="true" />
              </button>
            </li>
          ))}
        </ul>
        <input
          type="text"
          inputMode="email"
          autoComplete="off"
          autoCapitalize="none"
          spellCheck={false}
          aria-label="Add recipients"
          aria-invalid={error ? true : undefined}
          aria-describedby={error ? errorId : undefined}
          placeholder={value.length === 0 ? 'name@company.com, paste a list…' : 'Add another'}
          value={draft}
          onChange={(e) => {
            setDraft(e.target.value);
            if (error) setError(null);
          }}
          onKeyDown={onKeyDown}
          onPaste={onPaste}
          onBlur={() => draft.trim() && setDraft(commit(draft))}
          className="h-8 min-w-40 flex-1 bg-transparent text-base text-foreground outline-none placeholder:text-muted-foreground"
        />
      </div>
      {/* The line stays so a message does not push the form. It is an alert only while it has text. */}
      <div className="mt-2 min-h-5">
        {error ? (
          <p id={errorId} role="alert" className="text-sm text-danger">
            {error}
          </p>
        ) : null}
      </div>
    </div>
  );
}
