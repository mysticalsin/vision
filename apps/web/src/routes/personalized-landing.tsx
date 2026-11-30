import {
  visitorLabelFromLink,
  type ComposedPage,
  type PersonalizedLandingSpec,
} from '@vision/core';
import { useCallback, useEffect, useState } from 'react';
import { useParams, useSearchParams } from 'react-router';
import { PersonalizedLanding } from '@/components/landings/PersonalizedLanding';
import { ApiError, api } from '@/lib/api';
import '@/styles/landings.css';

interface PublicPersonalizedResponse {
  slug: string;
  spec: PersonalizedLandingSpec;
  page: ComposedPage;
}

type RouteState =
  | { kind: 'loading' }
  | { kind: 'ready'; data: PublicPersonalizedResponse }
  | { kind: 'missing' }
  | { kind: 'error' };

const PUBLIC_SLUG_RE = /^[a-z0-9-]{3,80}$/;

function isValidSlug(raw: string): boolean {
  const slug = raw.trim();
  return PUBLIC_SLUG_RE.test(slug) && !slug.includes('montu');
}

/** Public personalized landing briefing (`/p/:slug`). Opens with no sign-in. */
export default function PersonalizedLandingRoute() {
  const { slug = '' } = useParams();
  const [params] = useSearchParams();
  const [attempt, setAttempt] = useState(0);
  const [state, setState] = useState<RouteState>(() =>
    isValidSlug(slug) ? { kind: 'loading' } : { kind: 'missing' },
  );

  const retry = useCallback(() => {
    setAttempt((prev) => prev + 1);
  }, []);

  useEffect(() => {
    const cleanSlug = slug.trim();
    if (!isValidSlug(cleanSlug)) {
      setState({ kind: 'missing' });
      return;
    }

    const controller = new AbortController();
    setState({ kind: 'loading' });

    void api<PublicPersonalizedResponse>(`/api/public/p/${encodeURIComponent(cleanSlug)}`, {
      signal: controller.signal,
    }).then(
      (data) => {
        if (controller.signal.aborted) return;
        setState({ kind: 'ready', data });
      },
      (err: unknown) => {
        if (controller.signal.aborted) return;
        if (err instanceof ApiError && err.status === 404) {
          setState({ kind: 'missing' });
          return;
        }
        setState({ kind: 'error' });
      },
    );

    return () => {
      controller.abort();
    };
  }, [attempt, slug]);

  if (state.kind === 'loading') {
    return (
      <main className="story-status">
        <p role="status">Loading</p>
      </main>
    );
  }

  if (state.kind === 'missing') {
    return (
      <main className="story-status">
        <h1>This page is not available.</h1>
        <p>This briefing link may be unpublished, removed, or mistyped.</p>
      </main>
    );
  }

  if (state.kind === 'error') {
    return (
      <main className="story-status" role="alert">
        <h1>Could not load this briefing.</h1>
        <p>Check your connection and try again.</p>
        <p>
          <button
            type="button"
            className="story-accept mt-4 rounded-full border border-current px-5 py-2.5 text-sm font-medium"
            onClick={retry}
          >
            Try again
          </button>
        </p>
      </main>
    );
  }

  const { data } = state;
  const encodedSlug = encodeURIComponent(data.slug);

  return (
    <PersonalizedLanding
      key={data.slug}
      spec={data.spec}
      slug={data.slug}
      mode="public"
      visitorLabel={visitorLabelFromLink(params.get('as'))}
      grantEndpoint={(videoId) =>
        `/api/public/p/${encodedSlug}/videos/${encodeURIComponent(videoId)}/playback-grant`
      }
      posterEndpoint={(videoId) =>
        `/api/public/p/${encodedSlug}/videos/${encodeURIComponent(videoId)}/poster`
      }
    />
  );
}
