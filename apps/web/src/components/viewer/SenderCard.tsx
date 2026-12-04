import { Clock, Mail } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { formatLongDate, initialsOf, mailtoAddress, plainText } from '@/lib/format';

export interface SenderCardProps {
  sender: { name: string; email: string };
  title: string;
  /** The sender's note. Nothing is shown when they wrote none. */
  message: string | null;
  /** `null`: the link never expires, so there is nothing to say. */
  expiresAt: number | null;
}

/** Who shared the screening, a way to answer them, and when the link stops working. */
export function SenderCard({ sender, title, message, expiresAt }: SenderCardProps) {
  const address = mailtoAddress(sender.email);
  const subject = encodeURIComponent(title ? `Re: ${title}` : 'Re: your screening');
  const note = message ? plainText(message) : '';
  return (
    <section
      aria-label="Shared by"
      className="grid gap-4 rounded-3xl border border-white/10 bg-white/5 p-5 backdrop-blur"
    >
      <div className="flex items-center gap-4">
        <span
          aria-hidden="true"
          className="grid size-12 shrink-0 place-items-center rounded-full bg-purple text-base font-bold text-white"
        >
          {initialsOf(sender.name, sender.email)}
        </span>
        <div className="min-w-0">
          <p className="text-xs font-medium uppercase tracking-widest text-white/70">Shared by</p>
          <p className="truncate text-lg font-medium text-white">
            {plainText(sender.name) || sender.email}
          </p>
          <p className="truncate text-sm text-white/75">{sender.email}</p>
        </div>
      </div>
      {note ? (
        <blockquote className="whitespace-pre-line break-words border-l-2 border-purple-soft pl-4 text-sm leading-relaxed text-white/85">
          {note}
        </blockquote>
      ) : null}
      <Button asChild variant="secondary">
        <a href={`mailto:${address}?subject=${subject}`}>
          <Mail aria-hidden="true" /> Reply by email
        </a>
      </Button>
      {expiresAt !== null ? (
        <p className="flex items-center gap-2 text-sm text-white/75">
          <Clock className="size-4 shrink-0" aria-hidden="true" />
          Available until {formatLongDate(expiresAt)}
        </p>
      ) : null}
    </section>
  );
}
