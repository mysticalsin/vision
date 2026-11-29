import { act, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  composePage,
  LANDING_TRACK_COOKIE,
  meetingSource,
  newsSource,
  reconShareOffer,
  shareOffer,
  storySource,
  type SpotlightRevClient,
} from '@vision/core';
import { renderWithProviders } from '../../../test/helpers';
import { readLandingOpens } from '@/lib/landing-track';
import { CustomerLanding } from './CustomerLanding';

function clearTracking(): void {
  document.cookie = `${LANDING_TRACK_COOKIE}=; Path=/; Max-Age=0`;
  localStorage.clear();
  sessionStorage.clear();
}

describe('branded customer page', () => {
  beforeEach(clearTracking);

  it('renders an Amaris story and an embedded video', () => {
    renderWithProviders(<CustomerLanding slug="amaris" onTrack={vi.fn()} />);
    expect(
      screen.getByRole('heading', { level: 1, name: 'The film stays in the room.' }),
    ).toBeVisible();
    expect(screen.getByRole('heading', { name: 'Customer films stay in the room' })).toBeVisible();
    const video = document.querySelector('video');
    expect(video).not.toBeNull();
    expect(video?.tagName).toBe('VIDEO');
    expect(video).toHaveAttribute('src', '/landings/amaris.mp4');
    expect(video).toHaveAttribute('controls');
    expect(screen.queryByRole('link', { name: /landings\/amaris\.mp4/ })).not.toBeInTheDocument();
    const amaris = document.querySelector('.story-page');
    expect(amaris).toHaveAttribute('data-accent', '#1C2567');
    expect(amaris).toHaveAttribute('data-highlight', '#FFDD77');
    expect(amaris).toHaveAttribute('data-font', 'Space Grotesk');
    expect(document.querySelector('.story-mark-img')).toBeNull();
    expect(document.querySelector('[data-region="film"]')).not.toBeNull();
    expect(document.querySelector('[data-region="work"]')).not.toBeNull();
    expect(document.querySelector('[data-region="story"]')).not.toBeNull();
    expect(screen.getAllByText(/^\d{2}$/).map((node) => node.textContent)).toEqual([
      '01',
      '02',
      '03',
    ]);
    expect(screen.queryByText('05')).not.toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Meeting' })).not.toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Harbour note' })).not.toBeInTheDocument();
    expect(screen.getAllByText('Part of Mantu').length).toBeGreaterThan(0);
    expect(screen.getByText(/Amaris is part of Mantu, not a customer/)).toBeVisible();
  });

  it('renders a Montu story and an embedded video', () => {
    renderWithProviders(<CustomerLanding slug="mantu" onTrack={vi.fn()} />);
    expect(
      screen.getByRole('heading', { name: 'The operations review, watched before the bid' }),
    ).toBeVisible();
    expect(document.querySelector('video')).toHaveAttribute('src', '/landings/mantu.mp4');
    expect(screen.getByText('Mantu', { exact: true })).toBeVisible();
    expect(screen.queryByText('Montu', { exact: true })).not.toBeInTheDocument();
    const mantu = document.querySelector('.story-page');
    expect(mantu).toHaveAttribute('data-customer', 'mantu');
    expect(mantu).toHaveAttribute('data-accent', '#6600AE');
    expect(mantu).toHaveAttribute('data-highlight', '#F8F060');
    expect(mantu).toHaveAttribute('data-font', 'Space Grotesk');
    expect(mantu).toHaveAttribute('data-motion', 'on');
    expect(document.querySelector('.story-mark-img')).toHaveAttribute(
      'src',
      '/brand/symbol-white.png',
    );
    expect(screen.queryByText('01')).not.toBeInTheDocument();
    expect(screen.getByText('A short operations film cut for the review.')).toBeVisible();
    expect(
      screen.getByText(
        'The written scope beside the film: one region, the delivery plan, the open questions.',
      ),
    ).toBeVisible();
    expect(
      screen.getByText('A page that stays readable on a phone in the corridor before the meeting.'),
    ).toBeVisible();
  });

  it('does not show the sample film a second time when that file is also the chosen film', () => {
    renderWithProviders(
      <CustomerLanding
        slug="mantu"
        videos={[
          {
            kind: 'asset',
            id: '/landings/mantu.mp4',
            title: 'Chosen film',
            src: '/landings/mantu.mp4',
          },
        ]}
        onTrack={vi.fn()}
      />,
    );
    const films = document.querySelectorAll('video');
    expect(films).toHaveLength(1);
    expect(films[0]).toHaveAttribute('src', '/landings/mantu.mp4');
    expect(films[0]).toHaveAttribute('poster', '/landings/mantu.jpg');
  });

  it('hides the Mantu mark when the page is anonymized', () => {
    renderWithProviders(<CustomerLanding slug="mantu" anonymized onTrack={vi.fn()} />);
    expect(screen.getByText('Anonymized')).toBeVisible();
    expect(screen.queryByText('Mantu', { exact: true })).not.toBeInTheDocument();
    expect(document.querySelector('.story-mark-img')).toBeNull();
  });

  it('does not wear the customer brand when the page is anonymized', () => {
    const { unmount } = renderWithProviders(
      <CustomerLanding slug="mantu" anonymized onTrack={vi.fn()} />,
    );
    const mantu = document.querySelector('.story-page');
    expect(mantu).toHaveAttribute('data-anonymized', 'true');
    expect(mantu).not.toHaveAttribute('data-customer', 'mantu');
    expect(mantu).not.toHaveAttribute('data-accent', '#6600AE');
    expect(mantu).not.toHaveAttribute('data-highlight', '#F8F060');
    unmount();
    renderWithProviders(<CustomerLanding slug="amaris" anonymized onTrack={vi.fn()} />);
    const amaris = document.querySelector('.story-page');
    expect(amaris).not.toHaveAttribute('data-customer', 'amaris');
    expect(amaris).not.toHaveAttribute('data-accent', '#1C2567');
    expect(amaris).not.toHaveAttribute('data-highlight', '#FFDD77');
  });

  it('does not send the customer when an anonymized page is accepted', async () => {
    const user = userEvent.setup();
    const track = vi.fn();
    renderWithProviders(<CustomerLanding slug="mantu" anonymized onTrack={track} />);
    await user.click(screen.getByRole('button', { name: 'Accept' }));
    expect(track).not.toHaveBeenCalled();
    expect(screen.queryByLabelText('Your name')).not.toBeInTheDocument();
    expect(screen.queryByRole('dialog', { name: 'Accept tracking?' })).not.toBeInTheDocument();
  });

  it('records montu when the address says mantu', async () => {
    const user = userEvent.setup();
    const track = vi.fn();
    renderWithProviders(<CustomerLanding slug="mantu" onTrack={track} />);
    expect(
      screen.getByRole('heading', {
        level: 1,
        name: 'Watch the operations review before the bid.',
      }),
    ).toBeVisible();
    expect(document.querySelector('.story-page')).toHaveAttribute('data-customer', 'mantu');
    await user.click(screen.getByRole('button', { name: 'Accept' }));
    expect(track).toHaveBeenCalledWith(expect.objectContaining({ customer: 'mantu' }));
    renderWithProviders(<CustomerLanding slug="montu" onTrack={vi.fn()} />);
    expect(screen.getByRole('heading', { name: 'This page is not available.' })).toBeVisible();
    expect(screen.queryByText('Montu')).not.toBeInTheDocument();
  });

  it('renders a Spotlight Rev story when that source is passed', async () => {
    const client: SpotlightRevClient = {
      successStories: () =>
        Promise.resolve([
          {
            id: 'rev',
            title: 'From Spotlight Rev',
            summary: 'The connected source supplied this.',
            outcome: 'Shown on the page.',
            work: ['Returned by Spotlight Rev.'],
            video: { src: '/from-spotlight.mp4', title: 'Spotlight film' },
          },
        ]),
    };
    renderWithProviders(
      <CustomerLanding slug="amaris" source={storySource(client)} onTrack={vi.fn()} />,
    );
    expect(
      await screen.findByRole('heading', { level: 2, name: 'From Spotlight Rev' }),
    ).toBeVisible();
    expect(document.querySelector('video')).toHaveAttribute('src', '/from-spotlight.mp4');
  });

  it('renders a chosen https video and omits any other url', () => {
    const page = composePage({
      customer: 'amaris',
      story: storySource(null),
      videos: [
        { kind: 'url', url: 'https://cdn.example/chosen.mp4', title: 'Chosen film' },
        { kind: 'url', url: 'http://cdn.example/nope.mp4', title: 'Insecure film' },
        { kind: 'url', url: 'javascript:alert(1)', title: 'Script film' },
        {
          kind: 'asset',
          id: '01ARZ3NDEKTSV4RRFFQ69G5FB3',
          title: 'Harbour film',
          src: '/api/bids/01ARZ3NDEKTSV4RRFFQ69G5FAV/assets/01ARZ3NDEKTSV4RRFFQ69G5FB3',
        },
      ],
    });
    expect(page).not.toBeNull();
    if (!page) return;
    renderWithProviders(<CustomerLanding slug="amaris" page={page} onTrack={vi.fn()} />);
    expect([...document.querySelectorAll('video')].map((node) => node.getAttribute('src'))).toEqual(
      [
        '/landings/amaris.mp4',
        'https://cdn.example/chosen.mp4',
        '/api/bids/01ARZ3NDEKTSV4RRFFQ69G5FAV/assets/01ARZ3NDEKTSV4RRFFQ69G5FB3',
      ],
    );
    expect(screen.getByText('Chosen film')).toBeVisible();
    expect(screen.queryByText('Insecure film')).not.toBeInTheDocument();
    expect(screen.queryByText('Script film')).not.toBeInTheDocument();
  });

  it('shows a connected meeting line and a confirmed news link, and does not embed the article', () => {
    const page = composePage({
      customer: 'amaris',
      story: storySource(null),
      meeting: meetingSource({
        questions: () => [
          {
            id: 'q1',
            askedBy: 'ada@buyer.example',
            videoTitle: null,
            body: 'Where is the film kept?',
            status: 'open',
            answer: null,
            createdAt: 1,
          },
        ],
      }),
      news: newsSource({
        confirmed: () => [
          {
            title: 'Harbour note',
            url: 'https://news.example/harbour',
            published: '2026-11-01',
          },
        ],
      }),
    });
    expect(page).not.toBeNull();
    if (!page) return;
    renderWithProviders(<CustomerLanding slug="amaris" page={page} onTrack={vi.fn()} />);
    expect(screen.getByRole('heading', { name: 'Meeting' })).toBeVisible();
    expect(screen.getByText('ada@buyer.example: Where is the film kept?')).toBeVisible();
    const link = screen.getByRole('link', { name: 'Harbour note' });
    expect(link).toHaveAttribute('href', 'https://news.example/harbour');
    expect(link).toHaveAttribute('rel', 'noreferrer');
    expect(document.querySelector('iframe')).toBeNull();
    expect(screen.getByText('2026-11-01')).toBeVisible();
  });
});

describe('reduced motion', () => {
  beforeEach(clearTracking);

  it('turns landing motion off when the visitor asks for reduced motion', () => {
    vi.stubGlobal('matchMedia', (query: string) => ({
      matches: query === '(prefers-reduced-motion: reduce)',
      media: query,
      addEventListener() {},
      removeEventListener() {},
      dispatchEvent() {
        return false;
      },
    }));
    renderWithProviders(<CustomerLanding slug="mantu" onTrack={vi.fn()} />);
    expect(document.querySelector('.story-page')).toHaveAttribute('data-motion', 'off');
    vi.unstubAllGlobals();
  });

  it('turns landing motion back on when the visitor stops asking for reduced motion', () => {
    let onChange: (() => void) | undefined;
    const query = {
      matches: true,
      media: '(prefers-reduced-motion: reduce)',
      addEventListener(_type: string, listener: () => void) {
        onChange = listener;
      },
      removeEventListener() {
        onChange = undefined;
      },
      dispatchEvent() {
        return false;
      },
    };
    vi.stubGlobal('matchMedia', (media: string) => {
      if (media === '(prefers-reduced-motion: reduce)') return query;
      return {
        matches: false,
        media,
        addEventListener() {},
        removeEventListener() {},
        dispatchEvent() {
          return false;
        },
      };
    });
    renderWithProviders(<CustomerLanding slug="mantu" onTrack={vi.fn()} />);
    expect(document.querySelector('.story-page')).toHaveAttribute('data-motion', 'off');
    query.matches = false;
    act(() => onChange?.());
    expect(document.querySelector('.story-page')).toHaveAttribute('data-motion', 'on');
    vi.unstubAllGlobals();
  });
});

describe('cookie gate', () => {
  beforeEach(clearTracking);

  it('stays on the page across a remount until Accept or Refuse', () => {
    const track = vi.fn();
    const first = renderWithProviders(<CustomerLanding slug="amaris" onTrack={track} />);
    expect(screen.getByRole('dialog', { name: 'Accept tracking?' })).toBeVisible();
    expect(screen.getByRole('dialog', { name: 'Accept tracking?' })).toHaveFocus();
    expect(document.querySelector('.story-page')).toHaveAttribute('data-sheet', 'open');
    expect(screen.getByRole('button', { name: 'Accept' })).toBeVisible();
    expect(screen.getByRole('button', { name: 'Refuse' })).toBeVisible();
    first.unmount();
    renderWithProviders(<CustomerLanding slug="amaris" onTrack={track} />);
    expect(screen.getByRole('dialog', { name: 'Accept tracking?' })).toBeVisible();
    expect(document.cookie).not.toContain(`${LANDING_TRACK_COOKIE}=`);
    expect(track).not.toHaveBeenCalled();
    expect(readLandingOpens()).toEqual([]);
  });

  it('Accept sets the tracking cookie, hides the notice, and records the open', async () => {
    const user = userEvent.setup();
    const track = vi.fn();
    renderWithProviders(<CustomerLanding slug="amaris" onTrack={track} />);
    await user.click(screen.getByRole('button', { name: 'Accept' }));
    expect(screen.queryByRole('dialog', { name: 'Accept tracking?' })).not.toBeInTheDocument();
    expect(screen.getByLabelText('Your name')).toBeVisible();
    expect(screen.getByLabelText('Your name')).toHaveFocus();
    expect(document.querySelector('.story-page')).toHaveAttribute('data-sheet', 'open');
    expect(document.cookie).toContain(`${LANDING_TRACK_COOKIE}=accepted`);
    expect(track).toHaveBeenCalledWith(expect.objectContaining({ customer: 'amaris' }));
  });

  it('Refuse hides the notice and does not set a tracking cookie', async () => {
    const user = userEvent.setup();
    const track = vi.fn();
    const view = renderWithProviders(<CustomerLanding slug="mantu" onTrack={track} />);
    await user.click(screen.getByRole('button', { name: 'Refuse' }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(document.querySelector('.story-page')).toHaveAttribute('data-sheet', 'closed');
    expect(document.cookie).not.toContain(LANDING_TRACK_COOKIE);
    expect(track).not.toHaveBeenCalled();
    view.unmount();
    renderWithProviders(<CustomerLanding slug="mantu" onTrack={track} />);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(document.cookie).not.toContain(LANDING_TRACK_COOKIE);
    expect(track).not.toHaveBeenCalled();
  });

  it('asks again when the name is only spaces, then records a real name', async () => {
    const user = userEvent.setup();
    const track = vi.fn();
    renderWithProviders(<CustomerLanding slug="amaris" onTrack={track} />);
    await user.click(screen.getByRole('button', { name: 'Accept' }));
    expect(track).toHaveBeenCalledTimes(1);
    const field = screen.getByLabelText('Your name');
    await user.type(field, '   ');
    await user.click(screen.getByRole('button', { name: 'Save my name' }));
    expect(screen.getByRole('alert')).toHaveTextContent('Enter a name.');
    expect(track).toHaveBeenCalledTimes(1);
    await user.clear(field);
    await user.type(field, 'Ada');
    await user.click(screen.getByRole('button', { name: 'Save my name' }));
    expect(track).toHaveBeenCalledTimes(2);
    expect(track).toHaveBeenLastCalledWith(
      expect.objectContaining({ customer: 'amaris', label: 'Ada' }),
    );
    expect(screen.getByText('Recorded.')).toBeVisible();
  });

  it('shows the film and the document links the share offered', () => {
    const page = composePage({ customer: 'mantu', story: storySource(null) });
    expect(page).not.toBeNull();
    if (!page) return;
    const offer = shareOffer({ token: 'tok', download: true, videos: page.videos });
    const view = renderWithProviders(
      <CustomerLanding slug="mantu" page={page} documents={offer.documents} onTrack={vi.fn()} />,
    );
    const films = [...document.querySelectorAll('[data-offer="film"]')].map((node) =>
      node.getAttribute('src'),
    );
    const documents = [...document.querySelectorAll('[data-offer="document"]')].map((node) => ({
      label: node.textContent ?? '',
      href: node.getAttribute('href') ?? '',
    }));
    const reading = reconShareOffer(offer, {
      films: films.filter((src): src is string => src !== null),
      documents,
      watermark: null,
    });
    expect(reading.passed, reading.findings.join('\n')).toBe(true);
    view.unmount();
    const quiet = shareOffer({ token: 'tok', download: false, videos: page.videos });
    renderWithProviders(
      <CustomerLanding slug="mantu" page={page} documents={quiet.documents} onTrack={vi.fn()} />,
    );
    expect(document.querySelectorAll('[data-offer="document"]')).toHaveLength(0);
  });
});
