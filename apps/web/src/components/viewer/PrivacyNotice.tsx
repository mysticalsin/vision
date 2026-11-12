import { Lock } from 'lucide-react';
import type { ReactNode } from 'react';

/** Retention periods, as set in the global constraints: view events 24 months, codes 24 hours. */
const RETENTION = '24 months';

/** The one-paragraph version shown where the viewer gives their email address (spec §11). */
export function PrivacyNoticeShort({ sender, fullHref }: { sender: string; fullHref: string }) {
  return (
    <p className="flex items-start gap-3 text-xs leading-relaxed text-muted-foreground">
      <Lock className="mt-0.5 size-4 shrink-0 text-link" aria-hidden="true" />
      <span>
        We keep your email address and what you watch (when you open and play a video, and for how
        long) so {sender} knows the videos were seen, whether you were invited or opened a forwarded
        link (the sender is told about forwarded links), and a shortened IP address to protect
        access. We keep this for {RETENTION}. Mantu Group is responsible for your data.{' '}
        <a
          href={fullHref}
          target="_blank"
          rel="noopener"
          className="text-white underline underline-offset-4 hover:text-yellow"
        >
          Read the full privacy notice
        </a>
        .
      </span>
    </p>
  );
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="grid gap-2">
      <h2 className="text-xl font-medium text-white">{title}</h2>
      {children}
    </section>
  );
}

const body = 'text-base leading-relaxed text-white/80';

/** The full notice: what is collected, why, for how long, who is responsible, how to reach them. */
export function PrivacyNoticeFull({ contact }: { contact: string | null }) {
  return (
    <div className="grid gap-8">
      <Section title="Who is responsible">
        <p className={body}>
          Mantu Group is the controller of the personal data described here. Vision is the secure
          video library Mantu uses to share videos with customers.
        </p>
      </Section>
      <Section title="What we collect">
        <ul className={`${body} grid list-disc gap-1.5 pl-5`}>
          <li>The email address you use to open the screening.</li>
          <li>
            Your viewing activity: when you open the screening, which videos you play, how long you
            watch, how far you get and when you were last here.
          </li>
          <li>
            Viewing activity is recorded only after you allow it in the screening; your choice
            (allow or no) is kept as a record.
          </li>
          <li>
            Questions you ask in the screening and the answers you receive. Only you, the people who
            shared the screening and the Mantu staff who run Vision see them.
          </li>
          <li>A shortened IP address (its last part is removed), for security.</li>
          <li>
            Whether you were invited directly or opened a link that was forwarded to you. If you
            opened a forwarded link, the person who shared it is told.
          </li>
          <li>
            When you sign in, Cloudflare, which runs the sign-in step for us, also sees your email
            address, your full IP address and your user agent (the details your browser sends about
            itself), and keeps a log of the attempt. The link you opened is part of that step, so it
            appears in the log too.
          </li>
          <li>
            One session cookie that keeps you signed in to this screening, and a short-lived cookie
            from Cloudflare (30 minutes) that remembers you passed the sign-in step.
          </li>
        </ul>
      </Section>
      <Section title="Why we collect it">
        <p className={body}>
          So the person who shared the screening can see that the videos were seen, and by whom, and
          so that we can protect access to the videos: codes sent to your email, limits on repeated
          attempts, and spotting misuse. Viewing activity is recorded on your permission, which you
          give or refuse in the screening; protecting access relies on our legitimate interest in
          sharing work securely with business contacts. If the sender switched the watermark on,
          your email address also appears faintly over the picture, so a leaked recording can be
          traced.
        </p>
      </Section>
      <Section title="Who sees it">
        <p className={body}>
          The person who shared the screening, and the Mantu staff who run Vision. Cloudflare hosts
          the service and runs the email-code sign-in for us under a data processing agreement. We
          store data in the European Union; requests are handled at the nearest Cloudflare location,
          which can be outside it, under standard contractual clauses. We do not sell your data or
          use it for advertising.
        </p>
      </Section>
      <Section title="How long we keep it">
        <p className={body}>
          Viewing activity is deleted after {RETENTION}. Questions and answers are kept with the
          screening until you ask us to delete them. Sign-in codes are deleted after 24 hours.
          Cloudflare keeps its own sign-in log for as long as its own schedule says, which we do not
          control; ask us if you want it erased. Your session ends when the screening does, or after
          7 days.
        </p>
      </Section>
      <Section title="Cookies">
        <p className={body}>
          Two cookies, both strictly necessary: ours keeps you signed in to the screening and
          Cloudflare's remembers that you completed the sign-in step. There are no tracking or
          advertising cookies, so there is no cookie banner.
        </p>
      </Section>
      <Section title="Your rights and how to reach us">
        <p className={body}>
          You can ask to see, correct or erase your data, or object to how we use it, and you can
          complain to your data protection authority.{' '}
          {contact ? (
            <>
              Write to{' '}
              <a
                href={`mailto:${contact}`}
                className="text-white underline underline-offset-4 hover:text-yellow"
              >
                {contact}
              </a>
              .
            </>
          ) : null}
        </p>
      </Section>
    </div>
  );
}
