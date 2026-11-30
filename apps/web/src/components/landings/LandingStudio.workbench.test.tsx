import {
  LANDING_TRACK_COOKIE,
  synthesizePersonalizedLanding,
  type LandingVideoAttachment,
} from '@vision/core';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import PersonalizedLandingRoute from '@/routes/personalized-landing';
import { json, renderWithProviders } from '../../../test/helpers';
import { LandingStudio } from './LandingStudio';

globalThis.ResizeObserver ??= class {
  observe() {}
  unobserve() {}
  disconnect() {}
};

const VIDEO_CUSTOMER_ID = '01ARZ3NDEKTSV4RRFFQ69G5FAV';
const VIDEO_ANON_ID = '01ARZ3NDEKTSV4RRFFQ69G5FB3';
const VIDEO_BLOCKED_ID = '01ARZ3NDEKTSV4RRFFQ69G5FC9';
const BID_ID = '01ARZ3NDEKTSV4RRFFQ69G5FD1';
const KNOWLEDGE_ID = '01ARZ3NDEKTSV4RRFFQ69G5FE2';
const SCREENING_ID = '01ARZ3NDEKTSV4RRFFQ69G5FF3';
const LANDING_ID = '01ARZ3NDEKTSV4RRFFQ69G5FG4';
const LANDING_SECOND_ID = '01ARZ3NDEKTSV4RRFFQ69G5FH5';

const FORBIDDEN_JARGON = [
  'Art Director',
  'Visual Critic',
  'UX Architect',
  'Frontend Builder',
  'Montu',
] as const;

const SAMPLE_SOURCES = {
  videos: [
    {
      id: VIDEO_CUSTOMER_ID,
      title: 'Supply Chain Dispatch Walkthrough',
      section: 'customers',
      posterUrl: `/api/landing-pages/studio/videos/${VIDEO_CUSTOMER_ID}/poster`,
      durationMs: 245_000,
      serviceLine: 'Data & AI',
      offer: 'Operations',
      customers: ['Mantu', 'Helios Logistics'],
      summary: 'Live plant telemetry and automated dispatch orchestration.',
      chapters: [
        { title: 'Baseline visibility', startMs: 0 },
        { title: 'Dispatch engine', startMs: 75_000 },
      ],
      rightsBlock: null,
    },
    {
      id: VIDEO_ANON_ID,
      title: 'Anonymised Cloud Delivery Overview',
      section: 'anonymised',
      posterUrl: `/api/landing-pages/studio/videos/${VIDEO_ANON_ID}/poster`,
      durationMs: 120_000,
      serviceLine: 'Cloud',
      offer: null,
      customers: [],
      summary: 'Vendor-neutral platform engineering showcase.',
      chapters: [{ title: 'Architecture', startMs: 0 }],
      rightsBlock: null,
    },
    {
      id: VIDEO_BLOCKED_ID,
      title: 'Expired Rights Archive Film',
      section: 'customers',
      posterUrl: null,
      durationMs: 90_000,
      serviceLine: 'Advisory',
      offer: null,
      customers: ['Mantu'],
      summary: 'Cannot be attached under recorded rights.',
      chapters: [],
      rightsBlock: 'rights_expired',
    },
  ],
  bids: [
    {
      id: BID_ID,
      title: 'Helios European Modernization RFP',
      company: 'mantu' as const,
      updatedAt: Date.UTC(2026, 10, 20),
      coverage: { filled: 7, total: 9 },
    },
  ],
  knowledge: [
    {
      id: KNOWLEDGE_ID,
      title: 'Warehouse Telemetry Architecture Playbook',
      kind: 'reference',
      label: 'sales_knowledge',
      client: null,
      sector: 'Logistics',
      year: 2026,
    },
  ],
  screenings: [
    {
      id: SCREENING_ID,
      title: 'Helios Executive Pre-Read Room',
      createdAt: Date.UTC(2026, 10, 22),
      questionCount: 3,
    },
  ],
  facts: [
    {
      id: 'fact-1',
      company: 'mantu' as const,
      kind: 'scale',
      subject: 'Global presence',
      value: '65+ countries across 5 continents',
      source: 'Mantu Annual Report',
    },
  ],
  model: {
    saved: false,
    provider: null as 'anthropic' | 'gemini' | null,
    source: null as 'landing' | 'bid' | null,
  },
};

function clearTracking(): void {
  document.cookie = `${LANDING_TRACK_COOKIE}=; Path=/; Max-Age=0`;
  localStorage.clear();
  sessionStorage.clear();
}

function renderWorkbench() {
  return renderWithProviders(
    <MemoryRouter>
      <LandingStudio fullStage />
    </MemoryRouter>,
  );
}

describe('LandingStudio Workbench & Public /p/:slug Route', () => {
  beforeEach(() => {
    clearTracking();
    const mediaProto = Object.getPrototypeOf(document.createElement('video')) as HTMLMediaElement;
    vi.spyOn(mediaProto, 'play').mockImplementation(() => Promise.resolve());
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('updates the live visual preview before building as staff edit brand, recipient, context, archetype, anonymization, and device viewport', async () => {
    const user = userEvent.setup();
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const path = String(input).split('?')[0] ?? '';
        if (path === '/api/landing-pages/studio/sources') return json(SAMPLE_SOURCES);
        if (path === '/api/landing-pages/personalized') return json({ items: [] });
        if (path.endsWith('/shares')) return json({ shares: [] });
        return json({ error: { code: 'not_found', message: 'Not found' } }, 404);
      }),
    );

    const { container } = renderWorkbench();

    // Pre-build live preview is immediately visible and clearly marked unsaved
    expect(screen.getByText('Live preview (unsaved)')).toBeVisible();
    const preview = screen.getByRole('region', { name: 'Live landing preview' });
    expect(preview.querySelector('.plp-page')).toHaveAttribute('data-customer', 'mantu');
    expect(preview.querySelector('.plp-page')).toHaveAttribute('data-mode', 'preview');

    // Switch Customer to Amaris -> instant brand switch in live preview
    const customerSelect = screen.getByLabelText('Customer');
    await user.selectOptions(customerSelect, 'amaris');
    expect(preview.querySelector('.plp-page')).toHaveAttribute('data-customer', 'amaris');
    expect(preview.querySelector('.plp-page')).toHaveAttribute('data-accent', '#1C2567');

    // Type Recipient Company + Context -> appears live before clicking Generate
    await user.type(screen.getByLabelText('Recipient company'), 'Helios Logistics');
    await user.type(
      screen.getByLabelText('Customer context'),
      'Modernize 18 distribution hubs with 28% faster turnaround.',
    );
    expect(preview).toHaveTextContent('Helios Logistics');
    expect(preview).toHaveTextContent('Modernize 18 distribution hubs');

    // Switch Visual Archetype card -> instant layout change in live preview
    await user.click(screen.getByRole('button', { name: /Executive Brief/i }));
    expect(preview.querySelector('.plp-page')).toHaveAttribute('data-archetype', 'executive-brief');

    // Switch responsive preview device bezel (Desktop -> Tablet -> Mobile)
    const bezel = container.querySelector('.studio-viewport-bezel');
    expect(bezel).toHaveAttribute('data-device', 'desktop');
    await user.click(screen.getByRole('button', { name: /Tablet preview/i }));
    expect(bezel).toHaveAttribute('data-device', 'tablet');
    await user.click(screen.getByRole('button', { name: /Mobile preview/i }));
    expect(bezel).toHaveAttribute('data-device', 'mobile');

    // Toggle Anonymize -> scrubs customer & recipient immediately in live preview
    await user.click(screen.getByRole('checkbox', { name: 'Anonymize this briefing' }));
    expect(preview.querySelector('.plp-page')).toHaveAttribute('data-anonymized', 'true');
    expect(preview).not.toHaveTextContent('Helios Logistics');
    expect(preview).not.toHaveTextContent('Amaris');
  });

  it('manages AI design engine credentials with BidModel-safe labels and displays Active Design Skills & Stack', async () => {
    const user = userEvent.setup();
    let stored = {
      saved: false,
      provider: null as 'anthropic' | 'gemini' | null,
      source: null as 'landing' | 'bid' | null,
    };

    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const path = String(input).split('?')[0] ?? '';
        const method = init?.method ?? 'GET';
        if (path === '/api/landing-pages/studio/sources') {
          return json({ ...SAMPLE_SOURCES, model: stored });
        }
        if (path === '/api/landing-pages/studio/model-key' && method === 'PUT') {
          const parsed = JSON.parse(String(init?.body ?? '{}')) as {
            provider?: 'anthropic' | 'gemini';
            key?: string;
          };
          if (parsed.key && parsed.key.trim() !== '') {
            stored = { saved: true, provider: parsed.provider ?? 'anthropic', source: 'landing' };
          } else {
            stored = { saved: false, provider: null, source: null };
          }
          return json(stored);
        }
        if (path === '/api/landing-pages/personalized') return json({ items: [] });
        if (path.endsWith('/shares')) return json({ shares: [] });
        return json({ error: { code: 'not_found', message: 'Not found' } }, 404);
      }),
    );

    const { container } = renderWorkbench();
    const panel = screen.getByTestId('studio-model-panel');
    expect(within(panel).getByText('Deterministic mode')).toBeVisible();

    // Open AI engine & credentials drawer
    await user.click(within(panel).getByRole('button', { name: /AI engine & credentials/i }));

    // Ensure ZERO Playwright/TestingLibrary label collision with BidModel on /bids
    expect(within(panel).queryByLabelText(/Provider/i)).not.toBeInTheDocument();
    expect(within(panel).queryByLabelText(/^Key$/i)).not.toBeInTheDocument();
    expect(within(panel).queryByRole('button', { name: /^Save key$/i })).not.toBeInTheDocument();

    // Save Gemini credentials
    const secret = 'AIzaSyTestStudioSecret1234567890';
    await user.selectOptions(within(panel).getByLabelText('AI design engine'), 'gemini');
    await user.type(within(panel).getByLabelText('Engine API token'), secret);
    await user.click(within(panel).getByRole('button', { name: /Save studio credentials/i }));

    expect(await within(panel).findByText('Gemini connected')).toBeVisible();
    expect(within(panel).getByLabelText('Engine API token')).toHaveValue('');
    expect(container.textContent).not.toContain(secret);

    // Clear studio token
    await user.click(within(panel).getByRole('button', { name: /Clear studio token/i }));
    expect(await within(panel).findByText('Deterministic mode')).toBeVisible();

    // Expand Active Design Skills & Stack drawer
    await user.click(within(panel).getByRole('button', { name: /Active Design Skills & Stack/i }));
    expect(within(panel).getByText('frontend-design')).toBeVisible();
    expect(within(panel).getByText('web-design-guidelines')).toBeVisible();
    expect(within(panel).getByText('ui-ux-pro-max')).toBeVisible();
    expect(within(panel).getByText('impeccable')).toBeVisible();
    expect(within(panel).getByText('motion-replica')).toBeVisible();
    expect(within(panel).getByText('Playwright')).toBeVisible();
    expect(within(panel).getByText('pixelmatch')).toBeVisible();

    for (const banned of FORBIDDEN_JARGON) {
      expect(panel.textContent).not.toContain(banned);
    }
  });

  it('loads Vision videos with rights gating, filters anonymised videos, and auto-matches videos into the live preview', async () => {
    const user = userEvent.setup();
    const recommendSpy = vi.fn();

    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const path = String(input).split('?')[0] ?? '';
        const method = init?.method ?? 'GET';
        if (path === '/api/landing-pages/studio/sources') return json(SAMPLE_SOURCES);
        if (path === '/api/landing-pages/studio/recommend-videos' && method === 'POST') {
          recommendSpy(JSON.parse(String(init?.body ?? '{}')));
          return json({
            items: [
              {
                ...SAMPLE_SOURCES.videos[0],
                score: 26,
                reasons: [
                  'Matched recipient account (Helios Logistics)',
                  'Title matched topics: dispatch',
                ],
              },
            ],
          });
        }
        if (path.endsWith('/playback-grant') && method === 'POST') {
          return json({
            grant: 'studio-grant-1',
            exp: Date.now() + 300_000,
            now: Date.now(),
            base: '/api/play/studio-grant-1/',
          });
        }
        if (path === '/api/landing-pages/personalized') return json({ items: [] });
        if (path.endsWith('/shares')) return json({ shares: [] });
        return json({ error: { code: 'not_found', message: 'Not found' } }, 404);
      }),
    );

    renderWorkbench();

    // Videos load with formatted duration, chapter badge, and rights gating
    const customerTile = await screen.findByRole('button', {
      name: /Supply Chain Dispatch Walkthrough/i,
    });
    expect(customerTile).toHaveTextContent('4:05');
    expect(customerTile).toHaveTextContent('2 chapters');

    const blockedTile = screen.getByRole('button', { name: /Expired Rights Archive Film/i });
    expect(blockedTile).toBeDisabled();
    expect(blockedTile).toHaveTextContent('Rights blocked');

    // Auto-match Vision videos -> populates rationale and mounts video inside live preview
    await user.type(screen.getByLabelText('Recipient company'), 'Helios Logistics');
    await user.click(screen.getByRole('button', { name: /Auto-match Vision videos/i }));

    await waitFor(() => {
      expect(recommendSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          customer: 'mantu',
          recipientCompany: 'Helios Logistics',
          anonymized: false,
        }),
      );
    });

    expect(await screen.findByText(/Matched recipient account/i)).toBeVisible();
    const preview = screen.getByRole('region', { name: 'Live landing preview' });
    expect(preview).toHaveTextContent('Supply Chain Dispatch Walkthrough');
    expect(preview).toHaveTextContent('Dispatch engine');

    // Toggling Anonymize hides non-anonymised customer films and keeps only anonymised section
    await user.click(screen.getByRole('checkbox', { name: 'Anonymize this briefing' }));
    expect(
      screen.queryByRole('button', { name: /Supply Chain Dispatch Walkthrough/i }),
    ).not.toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: /Anonymised Cloud Delivery Overview/i }),
    ).toBeVisible();
  });

  it('attaches files, knowledge, proposals, meeting notes, and confirmed HTTPS news and submits multipart form data on generate', async () => {
    const user = userEvent.setup();
    let capturedFormData: FormData | null = null;

    const generatedSpec = synthesizePersonalizedLanding({
      customer: 'mantu',
      recipientCompany: 'Helios Logistics',
      context: 'Multi-source briefing with uploaded scope and meeting actions.',
      meetingNotes: 'Claire: Confirm regional data residency?',
      news: [
        {
          title: 'Freight milestone 2026',
          url: 'https://news.example.com/freight-2026',
          published: '2026-10-18',
        },
      ],
    });

    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const path = String(input).split('?')[0] ?? '';
        const method = init?.method ?? 'GET';
        if (path === '/api/landing-pages/studio/sources') return json(SAMPLE_SOURCES);
        if (path === '/api/landing-pages/personalized') return json({ items: [] });
        if (path === '/api/landing-pages/studio/generate' && method === 'POST') {
          if (init?.body instanceof FormData) {
            capturedFormData = init.body;
          }
          return json(
            {
              id: LANDING_ID,
              slug: 'mantu-helios-abc123',
              status: 'draft',
              engine: 'anthropic',
              spec: generatedSpec.spec,
              page: generatedSpec.page,
              pack: generatedSpec.pack,
              quality: generatedSpec.quality,
              saved: true,
            },
            201,
          );
        }
        if (path.endsWith('/shares')) return json({ shares: [] });
        return json({ error: { code: 'not_found', message: 'Not found' } }, 404);
      }),
    );

    renderWorkbench();

    // Tab 1: Attach a local file & a Vision Knowledge item
    await screen.findByRole('button', { name: /Warehouse Telemetry Architecture Playbook/i });
    const uploadFile = new File(
      ['Cloud telemetry reaches 18 hubs with 99.95% availability SLA.'],
      'helios-scope.txt',
      { type: 'text/plain' },
    );
    const fileInput = screen.getByLabelText('Upload briefing documents');
    fireEvent.change(fileInput, { target: { files: [uploadFile] } });
    const attachedFilesList = await screen.findByRole('list', { name: 'Attached files' });
    expect(within(attachedFilesList).getByText('helios-scope.txt')).toBeVisible();
    expect(screen.getByRole('region', { name: 'Live landing preview' })).toHaveTextContent(
      '99.95%',
    );

    await user.click(
      screen.getByRole('button', { name: /Warehouse Telemetry Architecture Playbook/i }),
    );

    // Tab 2: Attach a Bid Proposal
    await user.click(screen.getByRole('tab', { name: /Proposals/i }));
    await user.click(screen.getByRole('button', { name: /Helios European Modernization RFP/i }));

    // Tab 3: Attach Screening brief & freeform meeting notes
    await user.click(screen.getByRole('tab', { name: /Meeting Notes/i }));
    await user.click(screen.getByRole('button', { name: /Helios Executive Pre-Read Room/i }));
    await user.type(
      screen.getByLabelText('Meeting notes'),
      'Claire: Confirm regional data residency?',
    );

    // Tab 4: Validate news URL and add confirmed HTTPS link
    await user.click(screen.getByRole('tab', { name: /Facts & News/i }));
    await user.type(screen.getByLabelText('News headline'), 'Freight milestone 2026');
    await user.type(screen.getByLabelText('HTTPS address'), 'http://insecure.example/news');
    await user.click(screen.getByRole('button', { name: /Add news link/i }));
    expect(screen.getByRole('alert')).toHaveTextContent('Enter a valid public https:// URL.');

    await user.clear(screen.getByLabelText('HTTPS address'));
    await user.type(
      screen.getByLabelText('HTTPS address'),
      'https://news.example.com/freight-2026',
    );
    await user.click(screen.getByRole('button', { name: /Add news link/i }));
    const confirmedNewsList = screen.getByRole('list', { name: 'Confirmed news links' });
    expect(within(confirmedNewsList).getByText('Freight milestone 2026')).toBeVisible();

    // Live preview already reflects meeting brief & verified news before clicking Generate
    const livePreview = screen.getByRole('region', { name: 'Live landing preview' });
    expect(livePreview).toHaveTextContent('Confirm regional data residency?');
    expect(livePreview).toHaveTextContent('Freight milestone 2026');

    // Generate the page -> sends multipart/form-data with all attached sources
    await user.click(screen.getByRole('button', { name: 'Generate the page' }));

    expect(await screen.findByText('Built & saved')).toBeVisible();
    expect(screen.getByText('Claude Opus')).toBeVisible();
    expect(screen.getByRole('region', { name: 'Generated page' })).toBeVisible();
    expect(screen.getByText('Page generated for Mantu.')).toBeVisible();

    expect(capturedFormData).not.toBeNull();
    expect(capturedFormData!.get('customer')).toBe('mantu');
    expect(capturedFormData!.get('bidId')).toBe(BID_ID);
    expect(capturedFormData!.get('screeningId')).toBe(SCREENING_ID);
    expect(capturedFormData!.get('knowledgeIds')).toBe(JSON.stringify([KNOWLEDGE_ID]));
    expect(capturedFormData!.getAll('files')).toHaveLength(1);
  });

  it('publishes a generated page to /p/:slug, loads saved landings, and deletes with two-step confirmation', async () => {
    const user = userEvent.setup();
    const synthA = synthesizePersonalizedLanding({
      customer: 'mantu',
      recipientCompany: 'Helios Logistics',
      context: 'Briefing for Helios warehouse review.',
    });
    const synthB = synthesizePersonalizedLanding({
      customer: 'amaris',
      recipientCompany: 'Nordic Grid',
      archetype: 'editorial-dossier',
      context: 'Engineering proposal for Nordic Grid modernization.',
    });

    let savedList = [
      {
        id: LANDING_SECOND_ID,
        slug: 'amaris-nordic-grid-99',
        customer: 'amaris' as 'mantu' | 'amaris',
        recipientCompany: 'Nordic Grid',
        title: synthB.spec.headline,
        status: 'draft' as 'draft' | 'published',
        archetype: synthB.spec.archetype,
        anonymized: false,
        engine: 'gemini',
        videoCount: 1,
        qualityScore: synthB.quality.score,
        createdAt: Date.UTC(2026, 10, 24),
        updatedAt: Date.UTC(2026, 10, 25),
        publishedAt: null as number | null,
        publicUrl: null as string | null,
      },
    ];

    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const path = String(input).split('?')[0] ?? '';
        const method = init?.method ?? 'GET';
        if (path === '/api/landing-pages/studio/sources') return json(SAMPLE_SOURCES);
        if (path === '/api/landing-pages/personalized' && method === 'GET') {
          return json({ items: savedList });
        }
        if (path === '/api/landing-pages/studio/generate' && method === 'POST') {
          const item = {
            id: LANDING_ID,
            slug: 'mantu-helios-01',
            customer: 'mantu' as const,
            recipientCompany: 'Helios Logistics',
            title: synthA.spec.headline,
            status: 'draft' as const,
            archetype: synthA.spec.archetype,
            anonymized: false,
            engine: 'anthropic',
            videoCount: 0,
            qualityScore: synthA.quality.score,
            createdAt: Date.UTC(2026, 10, 26),
            updatedAt: Date.UTC(2026, 10, 26),
            publishedAt: null,
            publicUrl: null,
          };
          savedList = [item, ...savedList];
          return json(
            {
              id: LANDING_ID,
              slug: 'mantu-helios-01',
              status: 'draft',
              engine: 'anthropic',
              spec: synthA.spec,
              page: synthA.page,
              pack: synthA.pack,
              quality: synthA.quality,
              saved: true,
            },
            201,
          );
        }
        if (path === `/api/landing-pages/personalized/${LANDING_ID}` && method === 'PATCH') {
          savedList = savedList.map((entry) =>
            entry.id === LANDING_ID
              ? {
                  ...entry,
                  status: 'published',
                  publishedAt: Date.UTC(2026, 10, 27),
                  publicUrl: 'http://localhost:5173/p/mantu-helios-01',
                }
              : entry,
          );
          return json({
            id: LANDING_ID,
            slug: 'mantu-helios-01',
            customer: 'mantu',
            recipientCompany: 'Helios Logistics',
            title: synthA.spec.headline,
            status: 'published',
            archetype: synthA.spec.archetype,
            anonymized: false,
            engine: 'anthropic',
            spec: synthA.spec,
            quality: synthA.quality,
            videos: [],
            publicUrl: 'http://localhost:5173/p/mantu-helios-01',
          });
        }
        if (path === `/api/landing-pages/personalized/${LANDING_SECOND_ID}` && method === 'GET') {
          return json({
            id: LANDING_SECOND_ID,
            slug: 'amaris-nordic-grid-99',
            customer: 'amaris',
            recipientCompany: 'Nordic Grid',
            title: synthB.spec.headline,
            status: 'draft',
            archetype: synthB.spec.archetype,
            anonymized: false,
            engine: 'gemini',
            spec: synthB.spec,
            quality: synthB.quality,
            videos: [],
            publicUrl: null,
          });
        }
        if (
          path === `/api/landing-pages/personalized/${LANDING_SECOND_ID}` &&
          method === 'DELETE'
        ) {
          savedList = savedList.filter((entry) => entry.id !== LANDING_SECOND_ID);
          return new Response(null, { status: 204 });
        }
        if (path.endsWith('/shares')) return json({ shares: [] });
        return json({ error: { code: 'not_found', message: 'Not found' } }, 404);
      }),
    );

    renderWorkbench();

    // Generate & save
    await user.type(screen.getByLabelText('Recipient company'), 'Helios Logistics');
    await user.type(
      screen.getByLabelText('Customer context'),
      'Briefing for Helios warehouse review.',
    );
    await user.click(screen.getByRole('button', { name: 'Generate the page' }));

    expect(await screen.findByText('Built & saved')).toBeVisible();
    expect(
      screen.getByRole('link', { name: 'Export generated page as PowerPoint' }),
    ).toHaveAttribute('href', `/api/landing-pages/personalized/${LANDING_ID}/pptx`);

    // Publish to /p/:slug
    await user.click(screen.getByRole('button', { name: /Publish to \/p\//i }));
    const publicLink = await screen.findByRole('link', { name: /Open \/p\/mantu-helios-01/i });
    expect(publicLink).toHaveAttribute('href', '/p/mantu-helios-01');

    // Expand Craft Scorecard
    await user.click(screen.getByRole('button', { name: /Inspect scorecard/i }));
    expect(screen.getByText('Contrast (WCAG AA)')).toBeVisible();
    expect(screen.getByText('Motion discipline')).toBeVisible();

    // Load second saved briefing from SavedLandingsRail
    const rail = screen.getByTestId('saved-landings-rail');
    const loadButtons = within(rail).getAllByRole('button', { name: /Load in studio/i });
    await user.click(loadButtons[0]!);

    await waitFor(() => {
      expect(screen.getByRole('region', { name: 'Generated page' })).toHaveTextContent(
        'Nordic Grid',
      );
    });

    // Two-step delete on second saved briefing
    await user.click(within(rail).getByRole('button', { name: `Delete ${synthB.spec.headline}` }));
    await user.click(within(rail).getByRole('button', { name: 'Confirm delete' }));

    await waitFor(() => {
      expect(within(rail).queryByText('Nordic Grid')).not.toBeInTheDocument();
    });
  });

  it('renders the public /p/:slug route with Vision HLS playback grants and clean 404 handling', async () => {
    const libraryVideo: LandingVideoAttachment = {
      id: VIDEO_CUSTOMER_ID,
      kind: 'library',
      title: 'Supply Chain Dispatch Walkthrough',
      src: VIDEO_CUSTOMER_ID,
      poster: `/api/public/p/mantu-helios/videos/${VIDEO_CUSTOMER_ID}/poster`,
      durationMs: 245_000,
      featured: true,
      anonymized: false,
      chapters: [{ title: 'Baseline visibility', startMs: 0 }],
    };
    const publicResult = synthesizePersonalizedLanding({
      customer: 'mantu',
      recipientCompany: 'Helios Logistics',
      archetype: 'cinematic-screening',
      context: 'Helios Logistics executive walkthrough of live European dispatch telemetry.',
      videos: [libraryVideo],
    });

    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = String(input).split('?')[0] ?? '';
      const method = init?.method ?? 'GET';
      if (path === '/api/public/p/mantu-helios' && method === 'GET') {
        return json({
          slug: 'mantu-helios',
          spec: publicResult.spec,
          page: publicResult.page,
        });
      }
      if (
        path === `/api/public/p/mantu-helios/videos/${VIDEO_CUSTOMER_ID}/playback-grant` &&
        method === 'POST'
      ) {
        return json({
          grant: 'public-grant-xyz',
          exp: Date.now() + 300_000,
          now: Date.now(),
          base: '/api/play/public-grant-xyz/',
        });
      }
      return json({ error: { code: 'not_found', message: 'Not found' } }, 404);
    });
    vi.stubGlobal('fetch', fetchMock);
    const mediaProto = Object.getPrototypeOf(document.createElement('video')) as HTMLMediaElement;
    vi.spyOn(mediaProto, 'canPlayType').mockImplementation((type: string) =>
      type === 'application/vnd.apple.mpegurl' ? 'maybe' : '',
    );

    const view = renderWithProviders(
      <MemoryRouter initialEntries={['/p/mantu-helios']}>
        <Routes>
          <Route path="/p/:slug" element={<PersonalizedLandingRoute />} />
        </Routes>
      </MemoryRouter>,
    );

    expect(
      await screen.findByRole('heading', { level: 1, name: publicResult.spec.headline }),
    ).toBeVisible();
    expect(screen.getByRole('dialog', { name: 'Accept tracking?' })).toBeVisible();

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(
        `/api/public/p/mantu-helios/videos/${VIDEO_CUSTOMER_ID}/playback-grant`,
        expect.objectContaining({ method: 'POST' }),
      );
    });

    view.unmount();

    // Missing slug & forbidden montu slug show clean unavailable screen
    renderWithProviders(
      <MemoryRouter initialEntries={['/p/montu-secret']}>
        <Routes>
          <Route path="/p/:slug" element={<PersonalizedLandingRoute />} />
        </Routes>
      </MemoryRouter>,
    );

    expect(
      await screen.findByRole('heading', { name: 'This page is not available.' }),
    ).toBeVisible();
  });
});
