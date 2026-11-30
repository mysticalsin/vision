import { act, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  LANDING_ARCHETYPES,
  LANDING_TRACK_COOKIE,
  synthesizePersonalizedLanding,
  type LandingArchetype,
  type LandingVideoAttachment,
  type PersonalizedLandingSpec,
} from '@vision/core';
import { json, renderWithProviders } from '../../../test/helpers';
import { LandingVideoTheater } from './LandingVideoTheater';
import { PersonalizedLanding } from './PersonalizedLanding';

const FORBIDDEN_JARGON = [
  'Art Director',
  'Visual Critic',
  'UX Architect',
  'Frontend Builder',
  'Montu',
] as const;

const LIBRARY_VIDEO_A: LandingVideoAttachment = {
  id: '01ARZ3NDEKTSV4RRFFQ69G5FAV',
  kind: 'library',
  title: 'Supply Chain Operations Platform Walkthrough',
  src: '01ARZ3NDEKTSV4RRFFQ69G5FAV',
  durationMs: 245_000,
  serviceLine: 'Data & AI',
  summary: 'Executive walkthrough of live plant telemetry and automated dispatch orchestration.',
  featured: true,
  anonymized: false,
  chapters: [
    {
      title: 'Operational baseline',
      startMs: 0,
      endMs: 75_000,
      summary: 'Multi-site visibility across European depots.',
    },
    {
      title: 'Predictive dispatch engine',
      startMs: 75_000,
      endMs: 180_000,
      summary: 'Reducing turnaround variance by 28%.',
    },
    {
      title: 'Rollout governance',
      startMs: 180_000,
      endMs: 245_000,
      summary: 'Twelve-week deployment milestones.',
    },
  ],
};

const SAMPLE_VIDEO_B: LandingVideoAttachment = {
  id: 'sample-ops-reel',
  kind: 'sample',
  title: 'Field Engineering Briefing Film',
  src: '/landings/mantu.mp4',
  poster: '/landings/mantu.jpg',
  durationMs: 132_000,
  summary: 'Short companion film capturing field adoption and steering governance.',
  anonymized: false,
  chapters: [
    { title: 'Opening scope', startMs: 0 },
    { title: 'Team handoff', startMs: 62_000 },
  ],
};

function buildSpec(overrides: {
  customer?: 'mantu' | 'amaris';
  archetype?: LandingArchetype;
  anonymized?: boolean;
  reducedMotion?: boolean;
  videos?: readonly LandingVideoAttachment[];
}): PersonalizedLandingSpec {
  return synthesizePersonalizedLanding({
    customer: overrides.customer ?? 'mantu',
    recipientCompany: 'Helios Logistics',
    recipientName: 'Claire Moreau',
    archetype: overrides.archetype ?? 'cinematic-screening',
    anonymized: overrides.anonymized ?? false,
    reducedMotion: overrides.reducedMotion ?? false,
    context:
      'Helios Logistics is modernizing 18 European distribution hubs with a 28% turnaround improvement target over 12 weeks.',
    documents: [
      {
        id: 'doc-1',
        title: 'Architecture & Delivery Note',
        text: 'Cloud telemetry covers 18 sites with 99.95% uptime SLA. Phased rollout completes in 12 weeks with dedicated local leads.',
      },
    ],
    proposal: {
      id: 'prop-1',
      title: 'Operations Modernization Proposal',
      sections: [
        {
          id: 'scope',
          label: 'Delivery Scope',
          value:
            'Deploy real-time dispatch analytics across 18 hubs and establish steering reviews every 2 weeks.',
        },
        {
          id: 'governance',
          label: 'Governance & Enablement',
          value:
            'Co-led delivery pods train 45 regional planners and transition operations cleanly at week 12.',
        },
      ],
    },
    meetingNotes:
      'Claire: Confirm regional data residency boundaries before phase 2?\nMarc: Agreed on fortnightly steering committee cadence.\nPrepare security compliance checklist for IT review.',
    meetingQuestions: ['How quickly can the pilot depot go live?'],
    news: [
      {
        title: 'European freight automation reaches new milestone',
        url: 'https://news.example.com/freight-automation',
        published: '2026-10-18',
      },
    ],
    videos: overrides.videos ?? [LIBRARY_VIDEO_A, SAMPLE_VIDEO_B],
  }).spec;
}

function clearTracking(): void {
  document.cookie = `${LANDING_TRACK_COOKIE}=; Path=/; Max-Age=0`;
  localStorage.clear();
  sessionStorage.clear();
}

function mediaProto(): HTMLMediaElement {
  return Object.getPrototypeOf(document.createElement('video')) as HTMLMediaElement;
}

describe('PersonalizedLanding', () => {
  beforeEach(() => {
    clearTracking();
    vi.spyOn(mediaProto(), 'play').mockImplementation(() => Promise.resolve());
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it.each(LANDING_ARCHETYPES)(
    'renders archetype %s with rich grounded sections and zero internal persona jargon',
    (archetype) => {
      const spec = buildSpec({ customer: 'mantu', archetype });
      const { container } = renderWithProviders(
        <PersonalizedLanding spec={spec} slug="mantu-helios" mode="public" onTrack={vi.fn()} />,
      );

      const root = container.querySelector('.plp-page');
      expect(root).toHaveAttribute('data-archetype', archetype);
      expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent(spec.headline);
      expect(container.querySelector('[data-region="film"]')).not.toBeNull();
      expect(container.querySelector('[data-region="work"]')).not.toBeNull();
      expect(container.querySelector('[data-region="story"]')).not.toBeNull();
      expect(screen.getByText('Prepared with Vision')).toBeVisible();
      expect(screen.getByRole('heading', { name: 'Meeting brief & next steps' })).toBeVisible();

      const newsLink = screen.getByRole('link', {
        name: /European freight automation reaches new milestone/,
      });
      expect(newsLink).toHaveAttribute('href', 'https://news.example.com/freight-automation');
      expect(newsLink).toHaveAttribute('rel', 'noreferrer');

      const text = container.textContent ?? '';
      for (const banned of FORBIDDEN_JARGON) {
        expect(text).not.toContain(banned);
      }
    },
  );

  it('enforces Mantu vs Amaris brand tokens, marks, and work list numbering', () => {
    const mantuSpec = buildSpec({ customer: 'mantu', archetype: 'editorial-dossier' });
    const mantuView = renderWithProviders(
      <PersonalizedLanding spec={mantuSpec} slug="mantu-helios" onTrack={vi.fn()} />,
    );

    const mantuRoot = mantuView.container.querySelector('.plp-page');
    expect(mantuRoot).toHaveAttribute('data-customer', 'mantu');
    expect(mantuRoot).toHaveAttribute('data-accent', '#6600AE');
    expect(mantuRoot).toHaveAttribute('data-highlight', '#F8F060');
    expect(mantuRoot).toHaveAttribute('data-font', 'Space Grotesk');

    const mantuMark = mantuView.container.querySelector('.plp-mark-img');
    expect(mantuMark).not.toBeNull();
    expect(mantuMark).toHaveAttribute('src', '/brand/symbol-white.png');

    const mantuWork = mantuView.container.querySelector('[data-region="work"]');
    expect(mantuWork?.querySelectorAll('.plp-work-index')).toHaveLength(0);

    mantuView.unmount();

    const amarisSpec = buildSpec({ customer: 'amaris', archetype: 'executive-brief' });
    const amarisView = renderWithProviders(
      <PersonalizedLanding spec={amarisSpec} slug="amaris-helios" onTrack={vi.fn()} />,
    );

    const amarisRoot = amarisView.container.querySelector('.plp-page');
    expect(amarisRoot).toHaveAttribute('data-customer', 'amaris');
    expect(amarisRoot).toHaveAttribute('data-accent', '#1C2567');
    expect(amarisRoot).toHaveAttribute('data-highlight', '#FFDD77');
    expect(amarisRoot).toHaveAttribute('data-font', 'Space Grotesk');
    expect(amarisView.container.querySelector('.plp-mark-img')).toBeNull();
    expect(screen.getAllByText('Part of Mantu').length).toBeGreaterThan(0);

    const amarisWork = amarisView.container.querySelector('[data-region="work"]');
    const indices = [...(amarisWork?.querySelectorAll('.plp-work-index') ?? [])].map(
      (node) => node.textContent,
    );
    expect(indices).toEqual(['01', '02', '03']);
  });

  it('mounts VisionPlayer for library videos, requests playback grants, and seeks on chapter jump pills', async () => {
    const user = userEvent.setup();
    const grantFetch = vi.fn(async () =>
      json({
        grant: 'grant-token-123',
        exp: Date.now() + 300_000,
        now: Date.now(),
        base: '/api/play/grant-token-123/',
      }),
    );
    vi.stubGlobal('fetch', grantFetch);
    vi.spyOn(mediaProto(), 'canPlayType').mockImplementation((type: string) =>
      type === 'application/vnd.apple.mpegurl' ? 'maybe' : '',
    );

    const { container } = renderWithProviders(
      <LandingVideoTheater
        videos={[LIBRARY_VIDEO_A]}
        grantEndpoint={(id) => `/api/landing-pages/studio/videos/${id}/playback-grant`}
        posterEndpoint={(id) => `/api/videos/${id}/poster`}
        watermarkText="claire@helios.example"
        customer="mantu"
      />,
    );

    expect(container.querySelector('[data-region="film"]')).not.toBeNull();

    await waitFor(() => {
      expect(grantFetch).toHaveBeenCalledWith(
        `/api/landing-pages/studio/videos/${LIBRARY_VIDEO_A.id}/playback-grant`,
        expect.objectContaining({
          method: 'POST',
          body: JSON.stringify({ native: true }),
        }),
      );
    });

    const videoEl = container.querySelector('video');
    expect(videoEl).not.toBeNull();

    const chapterTwo = screen.getByRole('button', { name: /1:15.*Predictive dispatch engine/ });
    await user.click(chapterTwo);

    expect(chapterTwo).toHaveAttribute('data-active', 'true');
    expect(chapterTwo).toHaveAttribute('aria-current', 'true');
    expect(videoEl?.currentTime).toBe(75);
    expect(mediaProto().play).toHaveBeenCalled();
  });

  it('switches cleanly between multiple videos in the reel and seeks native videos on chapter click', async () => {
    const user = userEvent.setup();
    const { container } = renderWithProviders(
      <LandingVideoTheater
        videos={[LIBRARY_VIDEO_A, SAMPLE_VIDEO_B]}
        grantEndpoint={(id) => `/api/public/p/mantu-helios/videos/${id}/playback-grant`}
        customer="mantu"
      />,
    );

    expect(screen.getByRole('heading', { name: LIBRARY_VIDEO_A.title })).toBeVisible();
    expect(screen.getAllByText('4:05').length).toBeGreaterThanOrEqual(2);

    const secondCard = screen.getByRole('button', { name: /02.*Field Engineering Briefing Film/ });
    expect(secondCard).toHaveAttribute('aria-pressed', 'false');

    await user.click(secondCard);

    expect(secondCard).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByRole('heading', { name: SAMPLE_VIDEO_B.title })).toBeVisible();

    const nativeVideo = container.querySelector(
      'video[data-offer="film"]',
    ) as HTMLVideoElement | null;
    expect(nativeVideo).not.toBeNull();
    expect(nativeVideo).toHaveAttribute('src', '/landings/mantu.mp4');
    expect(nativeVideo).toHaveAttribute('poster', '/landings/mantu.jpg');

    const handoffChapter = screen.getByRole('button', { name: /1:02.*Team handoff/ });
    await user.click(handoffChapter);
    expect(nativeVideo?.currentTime).toBe(62);
  });

  it('hides customer name, recipient company, Mantu mark, and tracking calls in anonymized mode', async () => {
    const user = userEvent.setup();
    const onTrack = vi.fn();
    const anonSpec = buildSpec({
      customer: 'mantu',
      archetype: 'minimal-atelier',
      anonymized: true,
      videos: [
        {
          id: '01ARZ3NDEKTSV4RRFFQ69G5FB3',
          kind: 'library',
          title: 'Anonymised platform overview',
          src: '01ARZ3NDEKTSV4RRFFQ69G5FB3',
          section: 'anonymised',
          anonymized: true,
        },
      ],
    });

    const { container } = renderWithProviders(
      <PersonalizedLanding spec={anonSpec} mode="public" onTrack={onTrack} />,
    );

    const root = container.querySelector('.plp-page');
    expect(root).toHaveAttribute('data-anonymized', 'true');
    expect(root).not.toHaveAttribute('data-customer');
    expect(container.querySelector('.plp-mark-img')).toBeNull();
    expect(screen.getByText('Anonymized')).toBeVisible();
    expect(container.textContent).not.toContain('Mantu');
    expect(container.textContent).not.toContain('Helios Logistics');
    expect(container.textContent).not.toContain('Claire Moreau');

    await user.click(screen.getByRole('button', { name: 'Accept' }));
    expect(onTrack).not.toHaveBeenCalled();
    expect(screen.queryByLabelText('Your name')).not.toBeInTheDocument();
    expect(screen.queryByRole('dialog', { name: 'Accept tracking?' })).not.toBeInTheDocument();
  });

  it('disables animations and WebGL canvas when prefers-reduced-motion is active', () => {
    const listeners = new Set<() => void>();
    const query = {
      matches: true,
      media: '(prefers-reduced-motion: reduce)',
      addEventListener(_type: string, listener: () => void) {
        listeners.add(listener);
      },
      removeEventListener(_type: string, listener: () => void) {
        listeners.delete(listener);
      },
      dispatchEvent() {
        return false;
      },
    };
    vi.stubGlobal('matchMedia', (media: string) =>
      media === '(prefers-reduced-motion: reduce)'
        ? query
        : {
            matches: false,
            media,
            addEventListener() {},
            removeEventListener() {},
            dispatchEvent() {
              return false;
            },
          },
    );

    const spec = buildSpec({ customer: 'mantu', archetype: 'kinetic-showcase' });
    const { container } = renderWithProviders(
      <PersonalizedLanding spec={spec} slug="mantu-helios" onTrack={vi.fn()} />,
    );

    expect(container.querySelector('.plp-page')).toHaveAttribute('data-motion', 'off');
    expect(container.querySelector('.plp-ambient')).toHaveAttribute('data-ambient-engine', 'css');
    expect(container.querySelector('canvas')).toBeNull();

    query.matches = false;
    act(() => {
      for (const listener of listeners) listener();
    });
    expect(container.querySelector('.plp-page')).toHaveAttribute('data-motion', 'kinetic');
  });

  it('enforces the GDPR cookie gate for Accept, Refuse, and Visitor Name recording', async () => {
    const user = userEvent.setup();
    const onTrack = vi.fn();
    const spec = buildSpec({ customer: 'amaris', archetype: 'executive-brief' });

    const first = renderWithProviders(
      <PersonalizedLanding spec={spec} slug="amaris-helios" mode="public" onTrack={onTrack} />,
    );

    expect(screen.getByRole('dialog', { name: 'Accept tracking?' })).toBeVisible();
    await user.click(screen.getByRole('button', { name: 'Refuse' }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(document.cookie).not.toContain(LANDING_TRACK_COOKIE);
    expect(onTrack).not.toHaveBeenCalled();

    first.unmount();
    clearTracking();

    renderWithProviders(
      <PersonalizedLanding spec={spec} slug="amaris-helios" mode="public" onTrack={onTrack} />,
    );

    await user.click(screen.getByRole('button', { name: 'Accept' }));
    expect(document.cookie).toContain(`${LANDING_TRACK_COOKIE}=accepted`);
    expect(onTrack).toHaveBeenCalledWith(expect.objectContaining({ customer: 'amaris-helios' }));

    const field = screen.getByLabelText('Your name');
    await user.type(field, '   ');
    await user.click(screen.getByRole('button', { name: 'Save my name' }));
    expect(screen.getByRole('alert')).toHaveTextContent('Enter a name.');

    await user.clear(field);
    await user.type(field, 'Claire');
    await user.click(screen.getByRole('button', { name: 'Save my name' }));

    await waitFor(() => {
      expect(onTrack).toHaveBeenLastCalledWith(
        expect.objectContaining({ customer: 'amaris-helios', label: 'Claire' }),
      );
      expect(screen.getByText('Recorded.')).toBeVisible();
    });
  });

  it('keeps preview mode contained without stealing keyboard focus from Studio inputs', () => {
    const spec = buildSpec({ customer: 'mantu', archetype: 'cinematic-screening' });
    const { container } = renderWithProviders(
      <PersonalizedLanding spec={spec} slug="mantu-helios" mode="preview" onTrack={vi.fn()} />,
    );

    expect(container.querySelector('.plp-page')).toHaveAttribute('data-mode', 'preview');
    const dialog = screen.getByRole('dialog', { name: 'Accept tracking?' });
    expect(dialog).toBeVisible();
    expect(dialog).not.toHaveFocus();
  });
});
