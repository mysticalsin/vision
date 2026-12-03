import { describe, expect, it } from 'vitest';
import { assembleProposal } from '../bids/assemble.js';
import { meetingBrief, type BriefQuestion } from '../rooms.js';
import { spotlightRefFilm } from '../bids/spotlight-ref.js';
import {
  acceptLandingOpen,
  composePage,
  landingFromContext,
  LANDING_CONTEXT_LIMIT,
  LANDING_TRACK_COOKIE,
  hasTrackingCookie,
  landingChoice,
  landingOpenEvent,
  landingSourceNote,
  localSampleSource,
  meetingSource,
  newsSource,
  playableVideoSrc,
  publicHttpsUrl,
  storySource,
  trackingCookieAssignment,
  type SpotlightRevClient,
} from './landing.js';

describe('customer stories', () => {
  it('serves Amaris and Montu from the local sample when Spotlight Rev is not connected', async () => {
    const source = storySource(null);
    expect(source.id).toBe('local-sample');
    const amaris = await source.landing('amaris');
    const montu = await source.landing('Mantu');
    expect(await source.landing('montu')).toBeNull();
    expect(amaris?.name).toBe('Amaris');
    expect(amaris?.story.title).toBe('Customer films stay in the room');
    expect(amaris?.video.src).toBe('/landings/amaris.mp4');
    expect(montu?.name).toBe('Mantu');
    expect(montu?.name).not.toBe('Montu');
    expect(montu?.story.title).toBe('The operations review, watched before the bid');
    expect(montu?.video.src).toBe('/landings/mantu.mp4');
    expect(amaris?.origin).toBe('local-sample');
    expect(await source.landing('other')).toBeNull();
  });

  it('uses Spotlight Rev stories when a client is connected', async () => {
    const client: SpotlightRevClient = {
      successStories: (customer) => {
        expect(customer).toBe('amaris');
        return Promise.resolve([
          {
            id: 'rev-1',
            title: 'From Spotlight Rev',
            summary: 'Pulled from the connected source.',
            outcome: 'The page shows this story.',
            work: ['The engagement Spotlight Rev returned.'],
            video: { src: '/from-spotlight.mp4', title: 'Spotlight film' },
          },
        ]);
      },
    };
    const source = storySource(client);
    expect(source.id).toBe('spotlight-rev');
    expect(source.peek('amaris')).toBeUndefined();
    const landing = await source.landing('amaris');
    expect(landing?.origin).toBe('spotlight-rev');
    expect(landing?.name).toBe('Amaris');
    expect(landing?.story.title).toBe('From Spotlight Rev');
    expect(landing?.video.src).toBe('/from-spotlight.mp4');
    expect(landing?.headline).not.toBe(localSampleSource.peek('amaris')?.headline);
  });

  it('keeps the local film when a client returns no video src', async () => {
    const client: SpotlightRevClient = {
      successStories: () =>
        Promise.resolve([
          {
            id: 'ref-1',
            title: 'Warehouse cutover',
            summary: 'One region went live.',
            outcome: '',
            work: ['Warehouse cutover. One region went live.'],
            video: spotlightRefFilm(),
          },
        ]),
    };
    const source = storySource(client);
    const mantu = await source.landing('mantu');
    expect(mantu?.origin).toBe('local-sample');
    expect(mantu?.video.src).toBe('/landings/mantu.mp4');
    const amaris = await source.landing('Amaris');
    expect(amaris?.work.join(' ')).toContain('Amaris is part of Mantu');
    expect(await source.landing('montu')).toBeNull();
    expect(await source.landing('other')).toBeNull();
  });
});

describe('landing cookie gate', () => {
  it('stays pending until a choice, and tracks only after Accept', () => {
    expect(landingChoice('', null)).toBe('pending');
    expect(landingOpenEvent('amaris', 'pending', 10)).toBeNull();
    expect(landingChoice('', 'refused')).toBe('refused');
    expect(landingOpenEvent('amaris', 'refused', 10)).toBeNull();
    expect(hasTrackingCookie('')).toBe(false);

    const assignment = trackingCookieAssignment(false);
    expect(assignment.startsWith(`${LANDING_TRACK_COOKIE}=accepted`)).toBe(true);
    expect(assignment).not.toContain('Secure');
    expect(trackingCookieAssignment(true)).toContain('Secure');

    const stored = `${LANDING_TRACK_COOKIE}=accepted`;
    expect(hasTrackingCookie(stored)).toBe(true);
    expect(landingChoice(stored, 'refused')).toBe('accepted');
    expect(landingOpenEvent('Amaris', 'accepted', 22)).toEqual({ customer: 'amaris', at: 22 });
    expect(landingOpenEvent('Amaris', 'accepted', 22, 'Ada')).toEqual({
      customer: 'amaris',
      at: 22,
      label: 'Ada',
    });
    expect(
      acceptLandingOpen({ choice: 'refused', pageId: 'amaris', label: 'Ada', at: 22 }),
    ).toBeNull();
    expect(
      acceptLandingOpen({ choice: 'pending', pageId: 'amaris', label: 'Ada', at: 22 }),
    ).toBeNull();
    expect(
      acceptLandingOpen({ choice: 'accepted', pageId: 'amaris', label: 'Ada', at: 22 }),
    ).toEqual({
      pageId: 'amaris',
      label: 'Ada',
      at: 22,
    });
    expect(
      acceptLandingOpen({ choice: 'accepted', pageId: 'Mantu', label: 'Ada', at: 22 }),
    ).toEqual({
      pageId: 'mantu',
      label: 'Ada',
      at: 22,
    });
    expect(
      acceptLandingOpen({ choice: 'accepted', pageId: 'montu', label: 'Ada', at: 22 }),
    ).toBeNull();
  });
});

describe('landing source note', () => {
  it('names the local sample and a connected Spotlight Rev page, and stays quiet for a bid', () => {
    expect(landingSourceNote('local-sample')).toBe(
      'These stories are a local sample. Spotlight Rev is not connected, so nothing was pulled from it.',
    );
    expect(landingSourceNote('spotlight-rev')).toBe(
      'Stories on this page were pulled from Spotlight Rev.',
    );
    expect(landingSourceNote('bid')).toBe('');
  });
});

describe('composePage', () => {
  it('serves Amaris and Montu from the local sample', () => {
    const amaris = composePage({ customer: 'Amaris', story: storySource(null) });
    const montu = composePage({ customer: 'Mantu', story: storySource(null) });
    expect(composePage({ customer: 'montu', story: storySource(null) })).toBeNull();
    expect(amaris?.origin).toBe('local-sample');
    expect(amaris?.name).toBe('Amaris');
    expect(amaris?.headline).toBe('The film stays in the room.');
    expect(amaris?.sections.find((section) => section.kind === 'story')?.heading).toBe(
      'Customer films stay in the room',
    );
    expect(amaris?.videos[0]?.src).toBe('/landings/amaris.mp4');
    expect(montu?.name).toBe('Mantu');
    expect(montu?.name).not.toBe('Montu');
    expect(montu?.slug).toBe('mantu');
    expect(montu?.sections.find((section) => section.kind === 'story')?.heading).toBe(
      'The operations review, watched before the bid',
    );
    expect(montu?.videos[0]?.src).toBe('/landings/mantu.mp4');
    expect(composePage({ customer: 'other', story: storySource(null) })).toBeNull();
  });

  it('shows the sample film once when the chosen film is the same file', () => {
    const page = composePage({
      customer: 'mantu',
      story: storySource(null),
      videos: [
        {
          kind: 'asset',
          id: '/landings/mantu.mp4',
          title: 'Chosen film',
          src: '/landings/mantu.mp4',
        },
      ],
    });
    const films = page?.videos.filter((video) => video.src === '/landings/mantu.mp4') ?? [];
    expect(films).toHaveLength(1);
    expect(films[0]?.title).toBe('Operations review, embedded for Mantu');
    expect(films[0]?.poster).toBe('/landings/mantu.jpg');
    const both = composePage({
      customer: 'mantu',
      story: storySource(null),
      videos: [{ kind: 'url', url: 'https://cdn.example/other.mp4', title: 'Other reel' }],
    });
    expect(both?.videos.map((video) => video.src)).toEqual([
      '/landings/mantu.mp4',
      'https://cdn.example/other.mp4',
    ]);
  });

  it('puts a filled bid section on the same document and skips a null meeting and news source', () => {
    const page = composePage({
      customer: 'amaris',
      story: storySource(null),
      meeting: null,
      news: null,
      bid: assembleProposal({
        title: 'Harbour',
        company: 'mantu',
        fields: [
          { id: 'overview', label: 'Overview', status: 'filled', value: 'A warehouse film.' },
          { id: 'price', label: 'Pricing', status: 'empty', value: '' },
        ],
        media: [],
      }),
    });
    expect(page?.origin).toBe('local-sample');
    expect(page?.sections.find((section) => section.id === 'overview')?.body).toBe(
      'A warehouse film.',
    );
    expect(page?.sections.some((section) => section.id === 'price')).toBe(false);
    expect(page?.sections.some((section) => section.kind === 'meeting')).toBe(false);
    expect(page?.sections.some((section) => section.kind === 'news')).toBe(false);
    const connected = composePage({
      customer: 'amaris',
      story: storySource(null),
      meeting: { lines: () => null },
      news: { items: () => null },
    });
    expect(connected?.sections.some((section) => section.kind === 'meeting')).toBe(false);
    expect(connected?.sections.some((section) => section.kind === 'news')).toBe(false);
  });

  it('drops the customer name and a named video when the page is anonymized', () => {
    const page = composePage({
      customer: 'amaris',
      story: storySource(null),
      anonymized: true,
      videos: [
        {
          kind: 'asset',
          id: '01ARZ3NDEKTSV4RRFFQ69G5FAV',
          title: 'Walkthrough',
          src: '/api/bids/01ARZ3NDEKTSV4RRFFQ69G5FAV/assets/01ARZ3NDEKTSV4RRFFQ69G5FB0',
        },
        { kind: 'library', id: '01ARZ3NDEKTSV4RRFFQ69G5FB1', title: 'Anonymised reel' },
        {
          kind: 'url',
          url: 'https://cdn.example/reel.mp4',
          title: 'External reel',
          anonymized: true,
        },
        { kind: 'url', url: 'https://cdn.example/named.mp4', title: 'Named external' },
      ],
      bid: assembleProposal({
        title: 'Harbour',
        company: 'mantu',
        fields: [
          {
            id: 'overview',
            label: 'Overview',
            status: 'filled',
            value: 'Amaris renewed the work.',
          },
          { id: 'scope', label: 'Scope', status: 'filled', value: 'One region.' },
          {
            id: 'client_claim',
            label: 'Client-specific claims',
            status: 'filled',
            value: 'A quiet claim.',
          },
        ],
        media: [],
      }),
    });
    expect(page?.name).toBe('');
    expect(page?.anonymized).toBe(true);
    expect(page?.lede).toBe('');
    expect(
      page?.sections.some((section) => /amaris/i.test(`${section.heading} ${section.body}`)),
    ).toBe(false);
    expect(page?.sections.some((section) => section.id === 'client_claim')).toBe(false);
    expect(page?.sections.find((section) => section.id === 'scope')?.body).toBe('One region.');
    expect(page?.videos.map((video) => video.kind).sort()).toEqual(['library', 'url']);
    expect(page?.videos.some((video) => video.title === 'Walkthrough')).toBe(false);
    expect(page?.videos.some((video) => video.src === '/landings/amaris.mp4')).toBe(false);
    expect(playableVideoSrc('javascript:alert(1)')).toBeNull();
    expect(playableVideoSrc('http://cdn.example/film.mp4')).toBeNull();
    expect(playableVideoSrc('https://user:pass@cdn.example/film.mp4')).toBeNull();
    expect(playableVideoSrc('https://cdn.example/film.mp4?token=secret')).toBeNull();
    expect(playableVideoSrc('https://cdn.example/film.mp4#token=secret')).toBeNull();
    expect(publicHttpsUrl('https://cdn.example/a#access_token=secret')).toBeNull();
    expect(playableVideoSrc('https://cdn.example/film.mp4#t=12')).toBe(
      'https://cdn.example/film.mp4#t=12',
    );
    expect(playableVideoSrc('https://cdn.example/chosen.mp4')).toBe(
      'https://cdn.example/chosen.mp4',
    );
    expect(playableVideoSrc('/landings/amaris.mp4')).toBe('/landings/amaris.mp4');
    expect(playableVideoSrc('/landings/%2e%2e/secret')).toBeNull();
    expect(playableVideoSrc('/landings/%2E%2E/secret')).toBeNull();
    expect(playableVideoSrc('/landings/%252e%252e/secret')).toBeNull();
  });

  it('does not turn a same-origin path into a protocol-relative video address', () => {
    expect(playableVideoSrc('/.//evil.com/film.mp4')).toBeNull();
    expect(playableVideoSrc('/%2e%2e//evil.com/film.mp4')).toBeNull();
    expect(playableVideoSrc('/landings/amaris.mp4')).toBe('/landings/amaris.mp4');
  });

  it('adds nothing from a meeting or news source that is not connected', () => {
    expect(meetingSource(null).lines()).toBeNull();
    expect(newsSource(null).items()).toBeNull();
    expect(meetingSource({ questions: () => null }).lines()).toBeNull();
    expect(newsSource({ confirmed: () => null }).items()).toBeNull();
    const plain = composePage({ customer: 'Amaris', story: storySource(null) });
    const page = composePage({
      customer: 'Amaris',
      story: storySource(null),
      meeting: meetingSource(null),
      news: newsSource(null),
    });
    expect(page?.origin).toBe('local-sample');
    expect(page?.name).toBe('Amaris');
    expect(page?.sections).toEqual(plain?.sections);
    expect(page?.videos).toEqual(plain?.videos);
    expect(page?.sections.some((section) => section.kind === 'meeting')).toBe(false);
    expect(page?.sections.some((section) => section.kind === 'news')).toBe(false);
    expect(
      composePage({
        customer: 'amaris',
        meeting: meetingSource({ questions: () => [] }),
        news: newsSource({ confirmed: () => [] }),
      }),
    ).toBeNull();
  });

  it('adds meeting lines from meetingBrief and a confirmed news link', () => {
    const questions: BriefQuestion[] = [
      {
        id: 'c',
        askedBy: 'c@buyer.example',
        videoTitle: null,
        body: 'Question c\nwith a line break',
        status: 'open',
        answer: null,
        createdAt: 3,
      },
      {
        id: 'a',
        askedBy: 'a@buyer.example',
        videoTitle: null,
        body: 'Question a',
        status: 'open',
        answer: null,
        createdAt: 1,
      },
      {
        id: 'b',
        askedBy: 'b@buyer.example',
        videoTitle: 'Invoice matching',
        body: 'Question b',
        status: 'answered',
        answer: 'Answer b',
        createdAt: 2,
      },
      {
        id: 'd',
        askedBy: 'd@buyer.example',
        videoTitle: null,
        body: 'Question d',
        status: 'resolved',
        answer: 'Answer d',
        createdAt: 4,
      },
    ];
    const brief = meetingBrief(questions);
    const page = composePage({
      customer: 'amaris',
      story: storySource(null),
      meeting: meetingSource({ questions: () => questions }),
      news: newsSource({
        confirmed: () => [
          {
            title: 'Harbour note',
            url: 'https://news.example/harbour',
            published: '2026-11-01',
          },
          { title: 'Dropped', url: 'http://news.example/nope', published: '2026-11-02' },
          { title: 'Script', url: 'javascript:alert(1)', published: '2026-11-03' },
          { title: '   ', url: 'https://news.example/blank', published: '2026-11-04' },
        ],
      }),
    });
    const meeting = page?.sections.filter((section) => section.kind === 'meeting') ?? [];
    expect(meeting.map((section) => section.body)).toEqual([
      'a@buyer.example: Question a',
      'c@buyer.example: Question c with a line break',
      'b@buyer.example (Invoice matching): Question b Answer: Answer b',
    ]);
    expect(brief.open.map((question) => question.id)).toEqual(['a', 'c']);
    expect(meeting.every((section) => section.heading === 'Meeting')).toBe(true);
    expect(meeting.some((section) => section.body.includes('Question d'))).toBe(false);
    const news = page?.sections.filter((section) => section.kind === 'news') ?? [];
    expect(news).toEqual([
      {
        id: 'news-1',
        kind: 'news',
        heading: 'Harbour note',
        body: '2026-11-01',
        url: 'https://news.example/harbour',
      },
    ]);
    const hidden = composePage({
      customer: 'amaris',
      story: storySource(null),
      anonymized: true,
      meeting: meetingSource({
        questions: () => [
          {
            id: 'n',
            askedBy: 'ada@buyer.example',
            videoTitle: null,
            body: 'Amaris asked for the film',
            status: 'open',
            answer: null,
            createdAt: 1,
          },
          {
            id: 'k',
            askedBy: 'ada@buyer.example',
            videoTitle: null,
            body: 'Where is the film kept?',
            status: 'open',
            answer: null,
            createdAt: 2,
          },
        ],
      }),
      news: newsSource({
        confirmed: () => [
          {
            title: 'Amaris in the press',
            url: 'https://news.example/press',
            published: '2026-11-01',
          },
          {
            title: 'A public note',
            url: 'https://news.example/amaris-note',
            published: '2026-11-02',
          },
          {
            title: 'Warehouse note',
            url: 'https://news.example/warehouse',
            published: '2026-11-03',
          },
        ],
      }),
    });
    expect(hidden?.name).toBe('');
    expect(
      hidden?.sections.some((section) =>
        /amaris/i.test(`${section.heading} ${section.body} ${section.url ?? ''}`),
      ),
    ).toBe(false);
    expect(hidden?.sections.find((section) => section.kind === 'meeting')?.body).toBe(
      'ada@buyer.example: Where is the film kept?',
    );
    expect(hidden?.sections.find((section) => section.kind === 'news')).toEqual({
      id: 'news-3',
      kind: 'news',
      heading: 'Warehouse note',
      body: '2026-11-03',
      url: 'https://news.example/warehouse',
    });
  });
});

describe('landingFromContext', () => {
  it('builds Amaris and Mantu from the context and keeps the film', () => {
    const note = 'The warehouse lead wants this film before the review.';
    const mantu = landingFromContext({ customer: 'Mantu', context: note });
    const amaris = landingFromContext({
      customer: 'amaris',
      context: '  Show the Talk to Data film.  ',
    });
    expect(mantu?.slug).toBe('mantu');
    expect(mantu?.name).toBe('Mantu');
    expect(mantu?.origin).toBe('local-sample');
    expect(mantu?.videos[0]?.src).toBe('/landings/mantu.mp4');
    expect(mantu?.sections.find((section) => section.id === 'context_note')).toEqual({
      id: 'context_note',
      kind: 'bid',
      heading: 'Context',
      body: note,
    });
    expect(amaris?.slug).toBe('amaris');
    expect(amaris?.name).toBe('Amaris');
    expect(amaris?.videos[0]?.src).toBe('/landings/amaris.mp4');
    expect(amaris?.sections.find((section) => section.id === 'context_note')?.body).toBe(
      'Show the Talk to Data film.',
    );
  });

  it('refuses an empty note, a note that is too long, and the older spelling', () => {
    expect(landingFromContext({ customer: 'mantu', context: '   ' })).toBeNull();
    expect(landingFromContext({ customer: 'montu', context: 'A page for Montu' })).toBeNull();
    expect(landingFromContext({ customer: 'other', context: 'A page' })).toBeNull();
    expect(
      landingFromContext({ customer: 'mantu', context: 'a'.repeat(LANDING_CONTEXT_LIMIT + 1) }),
    ).toBeNull();
    expect(
      landingFromContext({ customer: 'mantu', context: 'a'.repeat(LANDING_CONTEXT_LIMIT) })?.slug,
    ).toBe('mantu');
  });
});

describe('public page addresses and visitor labels', () => {
  it('drops bidi control characters from a landing visitor name', () => {
    expect(
      acceptLandingOpen({
        choice: 'accepted',
        pageId: 'mantu',
        label: 'Ada\u202EevL',
        at: 1_700_000_000_000,
      })?.label,
    ).toBe('AdaevL');
  });

  it('drops a loopback, private, or link-local host, including one written as a single number', () => {
    expect(publicHttpsUrl('https://2130706433/film.mp4')).toBeNull();
    expect(playableVideoSrc('https://2130706433/film.mp4')).toBeNull();
    expect(publicHttpsUrl('https://127.0.0.1/film.mp4')).toBeNull();
    expect(publicHttpsUrl('https://[::1]/film.mp4')).toBeNull();
    expect(publicHttpsUrl('https://169.254.169.254/latest')).toBeNull();
    expect(publicHttpsUrl('https://127.0.0.1.nip.io/film.mp4')).toBeNull();
    expect(publicHttpsUrl('https://cdn.example/chosen.mp4')).toBe('https://cdn.example/chosen.mp4');
    expect(publicHttpsUrl('https://8.8.8.8/film.mp4')).toBe('https://8.8.8.8/film.mp4');
    expect(playableVideoSrc('https://cdn.example/chosen.mp4')).toBe(
      'https://cdn.example/chosen.mp4',
    );
  });
});
