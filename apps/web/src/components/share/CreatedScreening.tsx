import { ArrowUpRight, ChartColumn, CircleCheck, Info, MailWarning } from 'lucide-react';
import { useEffect, useRef, type ReactNode } from 'react';
import { Link } from 'react-router';
import { screeningsHref } from '@/components/shell/nav';
import { Button } from '@/components/ui/button';
import { useMe } from '@/lib/auth';
import type { CreatedShare } from '@/lib/shares';
import { CopyLink } from './CopyLink';

const people = (n: number) => `${n} recipient${n === 1 ? '' : 's'}`;

/** What happened to the invitations, in words, for each `emailDelivery` the API reports. */
function Delivery({ result }: { result: CreatedShare }) {
  const { emailDelivery, invitedCount, failedRecipients } = result;
  const failed = (
    <ul className="mt-2 flex flex-wrap gap-2" aria-label="Not reached">
      {failedRecipients.map((email) => (
        <li
          key={email}
          className="rounded-full bg-danger-soft px-3 py-1 text-xs font-medium text-danger"
        >
          {email}
        </li>
      ))}
    </ul>
  );
  const box = (icon: ReactNode, tone: string, children: ReactNode) => (
    <div className={`flex items-start gap-3 rounded-2xl px-4 py-3.5 text-sm ${tone}`}>
      <span className="mt-0.5 shrink-0">{icon}</span>
      <div className="min-w-0">{children}</div>
    </div>
  );
  const ok = <CircleCheck className="size-4" aria-hidden="true" />;
  const warn = <MailWarning className="size-4" aria-hidden="true" />;
  const info = <Info className="size-4" aria-hidden="true" />;

  switch (emailDelivery) {
    case 'sent':
      return box(
        ok,
        'bg-success-soft text-success-text',
        <p>
          {invitedCount === 1 ? 'Invitation' : 'Invitations'} sent to {people(invitedCount)}.
        </p>,
      );
    case 'dev-outbox':
      return box(
        ok,
        'bg-success-soft text-success-text',
        <p>
          {invitedCount === 1 ? 'Invitation' : 'Invitations'} sent to {people(invitedCount)}. This
          is a development environment: the emails are in the dev outbox, not delivered.
        </p>,
      );
    case 'partial':
      return box(
        warn,
        'bg-warning-soft text-warning-text',
        <>
          <p>
            Invitations sent to {invitedCount} of {invitedCount + failedRecipients.length}{' '}
            recipients. We could not reach these people, so copy the link and send it to them
            yourself.
          </p>
          {failed}
        </>,
      );
    case 'failed':
      return box(
        warn,
        'bg-danger-soft text-danger',
        <>
          <p>No invitation could be sent. Copy the link and send it yourself.</p>
          {failed}
        </>,
      );
    case 'disabled':
      return box(
        info,
        'bg-muted text-foreground',
        <p>Email isn&apos;t set up yet — copy the link and send it yourself.</p>,
      );
    case 'none':
      return box(
        info,
        'bg-muted text-foreground',
        <p>No invitations were sent. Copy the link and share it however you like.</p>,
      );
  }
}

/** The end of the builder: the link, whether the invitations went out, and where to go next. */
export function CreatedScreening({ result }: { result: CreatedShare }) {
  const me = useMe();
  const analytics = screeningsHref(me.data?.sections, `/screenings/${result.id}`);
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => heading.current?.focus(), []);

  return (
    <div className="mx-auto grid max-w-3xl gap-6">
      <section className="vx-rise relative overflow-hidden rounded-3xl bg-(image:--gradient-hero) p-6 text-white shadow-card sm:p-10">
        <img
          src="/brand/wave.png"
          alt=""
          className="pointer-events-none absolute inset-0 size-full object-cover opacity-15"
        />
        <div className="relative grid gap-6">
          <div>
            <p className="inline-flex items-center gap-2 rounded-full bg-yellow px-3.5 py-1 text-xs font-medium text-ink">
              <CircleCheck className="size-3.5" aria-hidden="true" />
              Ready to share
            </p>
            <h1
              ref={heading}
              tabIndex={-1}
              className="mt-4 text-3xl text-white outline-none sm:text-4xl"
            >
              Screening created
            </h1>
            <p className="mt-2 max-w-xl text-white/80">
              Anyone with this link can ask for a code at their email address and watch. You can
              revoke it at any time.
            </p>
          </div>
          <CopyLink url={result.url} />
        </div>
      </section>

      <div role="status">
        <Delivery result={result} />
      </div>

      <div className="flex flex-col gap-3 sm:flex-row">
        <Button asChild size="lg">
          <a href={result.url} target="_blank" rel="noopener noreferrer">
            Open screening
            <ArrowUpRight aria-hidden="true" />
            <span className="sr-only">(opens in a new tab)</span>
          </a>
        </Button>
        {analytics ? (
          <Button asChild size="lg" variant="secondary">
            <Link to={analytics}>
              <ChartColumn aria-hidden="true" />
              View analytics
            </Link>
          </Button>
        ) : null}
      </div>
    </div>
  );
}
