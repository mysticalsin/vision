import { api, ApiError } from '@/lib/api';
import {
  LANDING_POLICY,
  landingEmail,
  viewEventRequest,
  type LandingMediaGrant,
  type LandingPayload,
} from '@/lib/landing';
import { VisionPlayer } from '@/components/player/VisionPlayer';
import type { GrantSource } from '@/components/player/grant-loader';
import { ViewerShell } from '@/components/viewer/ViewerShell';
import { Button } from '@/components/ui/button';
import { Input, Label } from '@/components/ui/input';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useParams } from 'react-router';

type Visit = 'idle' | 'recorded' | 'skipped' | 'error';

function messageOf(err: unknown, fallback: string): string {
  return err instanceof ApiError ? err.message : fallback;
}

function PackVideo({
  slug,
  media,
  title,
  videoId,
}: {
  slug: string;
  media: LandingMediaGrant;
  title: string;
  videoId: string;
}) {
  const first = useRef<LandingMediaGrant | null>(media);
  const source = useMemo<GrantSource>(
    () => ({
      async getGrant(options) {
        if (options?.native !== true && first.current) {
          const current = first.current;
          first.current = null;
          return current;
        }
        return api<LandingMediaGrant>(`/api/public/l/${encodeURIComponent(slug)}/playback-grant`, {
          method: 'POST',
          body: { native: options?.native === true },
        });
      },
    }),
    [slug],
  );
  return <VisionPlayer source={source} sourceKey={videoId} title={title} />;
}

export default function LandingPackPage() {
  const { slug = '' } = useParams();
  const [pack, setPack] = useState<LandingPayload | null>(null);
  const [missing, setMissing] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [decision, setDecision] = useState<boolean | null>(null);
  const [email, setEmail] = useState('');
  const [busy, setBusy] = useState(false);
  const [visit, setVisit] = useState<Visit>('idle');
  const [visitError, setVisitError] = useState<string | null>(null);
  const sent = useRef(false);

  const load = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    setMissing(false);
    try {
      const body = await api<LandingPayload>(`/api/public/l/${encodeURIComponent(slug)}`);
      setPack(body);
      if (body.state === 'published') {
        setDecision(body.consent.analytics);
        if (body.consent.analytics === false) setVisit('skipped');
      }
    } catch (err) {
      setPack(null);
      if (err instanceof ApiError && err.status === 404) setMissing(true);
      else setLoadError(messageOf(err, 'Could not load this page.'));
    } finally {
      setLoading(false);
    }
  }, [slug]);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    if (!pack || pack.state !== 'published') return;
    const request = viewEventRequest(pack.consent.analytics);
    if (!request || sent.current) return;
    sent.current = true;
    void api(`/api/public/l/${encodeURIComponent(slug)}/events`, { method: 'POST', body: request })
      .then(() => setVisit('recorded'))
      .catch((err: unknown) => {
        setVisit('error');
        setVisitError(messageOf(err, 'This visit was not recorded.'));
      });
  }, [pack, slug]);

  async function choose(analytics: boolean) {
    const read = landingEmail(email);
    if (!('email' in read)) {
      setVisit('error');
      setVisitError(read.message);
      return;
    }
    setBusy(true);
    setVisitError(null);
    setVisit('idle');
    try {
      await api(`/api/public/l/${encodeURIComponent(slug)}/consent`, {
        method: 'POST',
        body: { email: read.email, analytics, policyVersion: LANDING_POLICY },
      });
    } catch (err) {
      setVisit('error');
      setVisitError(messageOf(err, 'Your choice was not saved.'));
      setBusy(false);
      return;
    }
    setDecision(analytics);
    const request = viewEventRequest(analytics);
    if (!request) {
      setVisit('skipped');
      setBusy(false);
      return;
    }
    try {
      await api(`/api/public/l/${encodeURIComponent(slug)}/events`, {
        method: 'POST',
        body: request,
      });
      setVisit('recorded');
    } catch (err) {
      setVisit('error');
      setVisitError(messageOf(err, 'This visit was not recorded.'));
    } finally {
      setBusy(false);
    }
  }

  const privacyHref = `/l/${slug}/privacy`;
  const emailProblem =
    visit === 'error' &&
    (visitError === 'Enter an email address.' || visitError === 'Enter a valid email address.');

  if (loading) {
    return (
      <ViewerShell privacyHref={privacyHref}>
        <p role="status" className="px-6 py-16 text-white/80">
          Loading page
        </p>
      </ViewerShell>
    );
  }

  if (missing) {
    return (
      <ViewerShell>
        <div className="grid flex-1 place-items-center px-6 pb-24 text-center">
          <div className="grid max-w-md gap-3">
            <h1 className="text-4xl text-white">This page is not available</h1>
            <p className="text-lg text-white/75">There is no page at this address.</p>
          </div>
        </div>
      </ViewerShell>
    );
  }

  if (loadError || !pack) {
    return (
      <ViewerShell privacyHref={privacyHref}>
        <div className="grid flex-1 place-items-center px-6 pb-24 text-center">
          <div className="grid max-w-md gap-4">
            <p role="alert" className="text-lg text-white">
              {loadError ?? 'Could not load this page.'}
            </p>
            <Button type="button" variant="secondary" onClick={() => void load()}>
              Try again
            </Button>
          </div>
        </div>
      </ViewerShell>
    );
  }

  if (pack.state === 'unavailable') {
    return (
      <ViewerShell privacyHref={privacyHref}>
        <div className="grid flex-1 place-items-center px-6 pb-24 text-center">
          <div className="grid max-w-md gap-3">
            <h1 className="text-4xl text-white">This page is not available right now</h1>
            <p className="text-lg text-white/75">{pack.message}</p>
          </div>
        </div>
      </ViewerShell>
    );
  }

  const [hero, video, cta] = pack.blocks;
  return (
    <ViewerShell privacyHref={privacyHref}>
      <div className="mx-auto grid w-full max-w-3xl gap-8 px-4 pb-16 sm:px-8">
        <header className="grid gap-3">
          <h1 className="text-balance text-4xl font-bold text-white sm:text-5xl">
            {hero.headline}
          </h1>
          {hero.subhead ? <p className="text-lg text-white/80">{hero.subhead}</p> : null}
        </header>
        <section
          className="rounded-3xl bg-card p-6 text-foreground"
          aria-label="Recording this visit"
        >
          {decision === null ? (
            <form
              noValidate
              className="grid gap-4"
              onSubmit={(event) => {
                event.preventDefault();
                void choose(true);
              }}
            >
              <p className="text-sm leading-relaxed text-muted-foreground">
                Nothing is recorded until you allow it. We keep the email address you give and the
                time you opened this page. We do not record how long you watch.
              </p>
              <div>
                <Label htmlFor="landing-email">Email address</Label>
                <Input
                  id="landing-email"
                  type="email"
                  autoComplete="email"
                  autoCapitalize="none"
                  spellCheck={false}
                  value={email}
                  aria-invalid={emailProblem || undefined}
                  aria-describedby={emailProblem ? 'landing-email-error' : undefined}
                  onChange={(event) => setEmail(event.target.value)}
                />
              </div>
              <div className="flex flex-wrap gap-3">
                <Button type="submit" loading={busy}>
                  Allow
                </Button>
                <Button
                  type="button"
                  variant="secondary"
                  disabled={busy}
                  onClick={() => void choose(false)}
                >
                  Don&apos;t allow
                </Button>
              </div>
            </form>
          ) : (
            <p className="text-sm text-muted-foreground">
              {decision
                ? 'You allowed a record of this visit.'
                : 'You chose not to record this visit.'}
            </p>
          )}
          {visit === 'recorded' ? <p role="status">This visit was recorded.</p> : null}
          {visit === 'skipped' ? <p role="status">This visit was not recorded.</p> : null}
          {visit === 'error' ? (
            <p
              id={emailProblem ? 'landing-email-error' : undefined}
              role="alert"
              className="text-sm text-danger"
            >
              {visitError}
            </p>
          ) : null}
        </section>
        <PackVideo slug={slug} media={pack.media} title={hero.headline} videoId={video.videoId} />
        <p>
          <Button asChild>
            <a href={cta.href} target="_blank" rel="noopener noreferrer">
              {cta.label}
            </a>
          </Button>
        </p>
      </div>
    </ViewerShell>
  );
}
