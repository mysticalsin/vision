import { LANDING_COOKIE, LANDING_SESSION_MAX_MS } from '@vision/core';
import { useParams } from 'react-router';
import { ViewerShell } from '@/components/viewer/ViewerShell';

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * What this page stores, in the same plain style as the screening notice.
 * It does not name a hosting company, and it does not promise a deletion job this version does not run.
 */
export default function LandingPackPrivacy() {
  const { slug = '' } = useParams();
  const days = Math.round(LANDING_SESSION_MAX_MS / DAY_MS);
  return (
    <ViewerShell privacyHref={`/l/${slug}/privacy`}>
      <div className="mx-auto grid w-full max-w-2xl gap-8 px-4 py-6 sm:px-8">
        <h1 className="text-3xl font-medium text-white">Privacy notice</h1>
        <section className="grid gap-2">
          <h2 className="text-xl font-medium text-white">Who is responsible</h2>
          <p className="text-base leading-relaxed text-white/80">
            Mantu Group is the controller of the personal data described here. Vision is the secure
            video library Mantu uses to share videos.
          </p>
        </section>
        <section className="grid gap-2">
          <h2 className="text-xl font-medium text-white">What we collect</h2>
          <ul className="grid list-disc gap-1.5 pl-5 text-base leading-relaxed text-white/80">
            <li>The email address you type when you choose whether this visit is recorded.</li>
            <li>
              If you choose Allow, the time you opened this page and which page it was. We do not
              record how long you watch, and we do not use another company&apos;s tracker.
            </li>
            <li>
              If you choose Don&apos;t allow, we keep that choice and we do not record the visit. A
              later Don&apos;t allow stops later visits from being recorded. A visit already
              recorded stays until it is deleted. This page does not delete those records on a
              timer.
            </li>
          </ul>
        </section>
        <section className="grid gap-2">
          <h2 className="text-xl font-medium text-white">Cookies</h2>
          <p className="text-base leading-relaxed text-white/80">
            One cookie, <span className="font-medium text-white">{LANDING_COOKIE}</span>, remembers
            the choice on this page for {days} {days === 1 ? 'day' : 'days'}. It is only for this
            site.
          </p>
        </section>
        <p className="text-sm text-white/70">
          <a
            href={`/l/${slug}`}
            className="text-white underline underline-offset-4 hover:text-yellow"
          >
            Back to the page
          </a>
        </p>
      </div>
    </ViewerShell>
  );
}
